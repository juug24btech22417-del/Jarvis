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
const { createFcmManager } = require("./relayFcm.cjs");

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
  nativeVoice: "",
  speakingRate: 1.0,
  pitch: 0.96,
  ttsMode: "auto", // "auto" | "edge" | "native"
  batterySaver: false,
  reducedMotion: false,
  suppressWhenActive: false,
  ringtoneLabel: "Jarvis Pulse",
};

// Shorten long desktop-style outputs (tables, numbered lists, multi-line dumps)
// for natural spoken playback while keeping the full text in captions.
function shapeForSpeech(raw) {
  const s = String(raw || "").trim();
  if (s.length <= 240 && !/^\s*\d+\.\s/m.test(s)) return normalizeForSpeech(s);
  const lines = s.split(/\r?\n+/).map((l) => l.trim()).filter(Boolean);
  if (lines.length >= 3) {
    const lead = lines[0];
    const items = lines.slice(1, 3).map((l) => l.replace(/^\d+\.\s*/, "").split("·")[0].trim());
    return normalizeForSpeech(`${lead} Top items are ${items.join(", and ")}. Full details are on your screen.`);
  }
  const firstSentence = s.match(/^[^.!?]+[.!?]/);
  if (s.length > 280 && firstSentence) {
    return normalizeForSpeech(`${firstSentence[0]} I have placed the full breakdown on your screen.`);
  }
  return normalizeForSpeech(s);
}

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
// Keep only direct call-control reflexes here; let greetings and conversation
// flow through Jarvis's real intelligence (/api/chat) for authentic replies.
function tryLocalReflex(text, callState) {
  const t = String(text || "").trim().toLowerCase().replace(/[.,!?]+$/g, "");
  if (!t) return null;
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
  if (/^(?:thanks|thank you|cheers|appreciate it)$/.test(t)) {
    return { kind: "ack", reply: "Always a pleasure, Dhruv." };
  }
  if (/^(?:ok|okay|got it|cool|great|alright|sounds good|fine|perfect)$/.test(t)) {
    return { kind: "ack", reply: "Noted. Anything else?" };
  }
  if (/^(?:never ?mind|forget it|cancel that)$/.test(t)) {
    return { kind: "cancel", reply: "Cancelled." };
  }
  return null;
}

// Resolve a pending approval instantly by voice ("approve" / "denied" / "yes" / "no").
function matchApprovalVoice(text) {
  const t = String(text || "").trim().toLowerCase().replace(/[.,!?]+$/g, "");
  if (/^(?:approve|approved|allow|yes|yeah|yep|go ahead|confirm|proceed|do it|sure)$/.test(t)) return "approved";
  if (/^(?:deny|denied|decline|declined|reject|rejected|no|nope|don'?t|do not|cancel|stop it|abort)$/.test(t)) return "denied";
  return null;
}

function dayPart(now = new Date()) {
  const h = now.getHours();
  if (h < 5) return "late evening";
  if (h < 12) return "morning";
  if (h < 17) return "afternoon";
  return "evening";
}

const recentGreetings = [];
function rememberGreeting(line) {
  recentGreetings.push(line);
  if (recentGreetings.length > 6) recentGreetings.shift();
  return line;
}

function pickDryGreeting(part) {
  const pool = [
    `Good ${part === "late evening" ? "evening" : part}, Dhruv. I was beginning to wonder if you had forgotten my number.`,
    `Ah, Dhruv. The ${part} is still salvageable. What are we breaking today?`,
    `Online and entirely at your disposal, Dhruv. Though I do hope this isn't another emergency involving CSS.`,
    `Good ${part === "late evening" ? "evening" : part}, Dhruv. All systems nominal, patience freshly recalibrated. Go ahead.`,
    `Present and accounted for, Dhruv. Do try to pace yourself this ${part === "late evening" ? "evening" : part}.`,
    `Back again, Dhruv? Splendid. The laptop hasn't caught fire yet. What's the plan?`,
    `Good ${part === "late evening" ? "evening" : part}. I'm listening—assuming this won't take all night.`,
    `Right then, Dhruv. Ready when you are, within the reasonable bounds of physics.`,
  ];
  const candidates = pool.filter((g) => !recentGreetings.includes(g));
  const list = candidates.length ? candidates : pool;
  return rememberGreeting(list[Math.floor(Math.random() * list.length)]);
}

async function generateJarvisGreeting(contextNote) {
  const part = dayPart();
  const avoid = recentGreetings.length ? `Do NOT repeat any of these: ${recentGreetings.slice(-3).join(" | ")}.` : "";
  const prompt = [
    `Dhruv just started a live voice call with you on his phone.`,
    `It is currently ${part} local time.`,
    contextNote ? `Call context: ${contextNote}.` : "",
    avoid,
    `Greet him in ONE short, witty, dry-humored British-assistant sentence (under 20 words), calm and charismatic like an intelligent butler—never cheesy, never robotic, never the same generic greeting. No markdown or quotes.`,
  ].filter(Boolean).join(" ");

  try {
    const r = await fetch(`${APP_BASE}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", content: prompt }],
        channel: "phone",
        stream: false,
      }),
      signal: AbortSignal.timeout(1800),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const raw = await r.text();
    let out = "";
    if (raw.trim().startsWith("{")) {
      try {
        const j = JSON.parse(raw);
        out = String(j.content || j.reply || j.choices?.[0]?.message?.content || "").trim();
      } catch {}
    } else if (raw.includes("data:")) {
      for (const line of raw.split(/\r?\n/)) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const j = JSON.parse(payload);
          const d = j.choices?.[0]?.delta?.content ?? j.content;
          if (typeof d === "string") out += d;
        } catch {}
      }
      out = out.trim();
    } else {
      out = raw.trim();
    }
    out = out
      .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "")
      .replace(/<function=[\s\S]*?<\/function>/gi, "")
      .replace(/<\/?(?:parameter|tool_call|function)[^>]*>/gi, "")
      .replace(/^["']|["']$/g, "")
      .trim()
      .slice(0, 220);
    if (out && !recentGreetings.includes(out)) return rememberGreeting(out);
  } catch {
    // Offline fallback only when desktop server is unreachable.
  }
  return pickDryGreeting(part);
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
  const raw = [];
  let buf = "";
  const lines = clean.split(/\r?\n+/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      buf += ch;
      if (ch === "." || ch === "!" || ch === "?") {
        const prev = i > 0 ? line[i - 1] : "";
        const next = i + 1 < line.length ? line[i + 1] : "";
        const isDecimal = ch === "." && /\d/.test(prev) && /\d/.test(next);
        const isListNum = ch === "." && /^\s*\d+\.$/.test(buf.trim());
        const isAbbrev = ch === "." && /\b(?:Mr|Mrs|Ms|Dr|Prof|St|vs|etc|e\.g|i\.e)\.$/i.test(buf.trim());
        const atBoundary = next === "" || /\s/.test(next);
        if (!isDecimal && !isListNum && !isAbbrev && atBoundary && buf.trim().length >= 3) {
          raw.push(buf.trim());
          buf = "";
        }
      }
    }
    if (buf.trim()) {
      raw.push(buf.trim());
      buf = "";
    }
  }
  // Coalesce consecutive short sentences into natural speech chunks (~220 chars)
  // so edge-tts preserves natural intonation across periods with zero dead gaps.
  const out = [];
  let cur = "";
  for (const s of raw) {
    if (!cur) cur = s;
    else if (cur.length + 1 + s.length <= 220) cur += " " + s;
    else {
      out.push(cur);
      cur = s;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// Extract complete natural sentences from a streaming token buffer without clipping the tail.
function popReadySentences(buffer) {
  const ready = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    const ch = buffer[i];
    if (ch === "\n" || ch === "." || ch === "!" || ch === "?") {
      const slice = buffer.slice(start, i + 1).trim();
      const prev = i > 0 ? buffer[i - 1] : "";
      const next = i + 1 < buffer.length ? buffer[i + 1] : "";
      if (ch === "\n") {
        if (slice.length >= 2) {
          ready.push(slice);
          start = i + 1;
        }
        continue;
      }
      const isDecimal = ch === "." && /\d/.test(prev) && /\d/.test(next);
      const isListNum = ch === "." && /^\s*\d+\.$/.test(slice);
      const isAbbrev = ch === "." && /\b(?:Mr|Mrs|Ms|Dr|Prof|St|vs|etc|e\.g|i\.e)\.$/i.test(slice);
      const atBoundary = next === "" || /\s/.test(next);
      if (!isDecimal && !isListNum && !isAbbrev && atBoundary && i + 1 < buffer.length && slice.length >= 12) {
        ready.push(slice);
        start = i + 1;
      }
    }
  }
  return { ready, rest: buffer.slice(start) };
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

function mount(app, { devices, origins, continuity, portal }) {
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
  const taskWatches = new Map(); // taskId -> { taskId, label, priority, status, createdAt, summary }
  const pendingApprovals = new Map(); // approvalId -> { id, title, detail, actionKind, createdAt, expiresAt, status }
  const fcm = createFcmManager(DATA_DIR);
  let lastDesktopActivityAt = 0;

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

  let eventSeq = 0;
  const eventLog = [];
  const MAX_EVENT_LOG = 100;

  function broadcast(type, payload = {}) {
    eventSeq += 1;
    const envelope = {
      seq: eventSeq,
      type,
      at: Date.now(),
      callId: currentCall?.id || null,
      state: currentCall?.state || "idle",
      ...payload,
    };
    eventLog.push(envelope);
    if (eventLog.length > MAX_EVENT_LOG) eventLog.shift();
    const msg = JSON.stringify(envelope);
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
    if (
      prefs.suppressWhenActive &&
      p !== "critical" &&
      p !== "approval_required" &&
      lastDesktopActivityAt &&
      Date.now() - lastDesktopActivityAt < 60_000
    ) {
      return { allow: false, reason: "User active on laptop; downgraded to quiet alert." };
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
        const sinceSeq = Number.isSafeInteger(msg.sinceSeq) ? msg.sinceSeq : 0;
        const missed = sinceSeq > 0 ? eventLog.filter((e) => e.seq > sinceSeq) : [];
        ws.send(JSON.stringify({
          type: "relay.ready",
          at: Date.now(),
          seq: eventSeq,
          replayed: missed.length,
          call: publicCall(currentCall),
          tasks: [...taskWatches.values()].slice(0, 12),
          pendingApprovals: [...pendingApprovals.values()].filter((a) => a.status === "pending" && a.expiresAt > Date.now()),
          prefs: {
            voice: prefs.voice,
            speakingRate: prefs.speakingRate,
            ttsMode: prefs.ttsMode,
            batterySaver: prefs.batterySaver,
            reducedMotion: prefs.reducedMotion,
            suppressWhenActive: prefs.suppressWhenActive,
          },
        }));
        for (const ev of missed) {
          try { ws.send(JSON.stringify(ev)); } catch {}
        }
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

  // ── Persistent Edge-TTS Worker (eliminates Python startup per sentence) ───
  const TTS_WORKER_SCRIPT = [
    path.join(__dirname, "../../../scripts/edge-tts-worker.py"),
    path.join(process.cwd(), "scripts/edge-tts-worker.py"),
  ].find((p) => fs.existsSync(p));
  let ttsWorker = null;
  let ttsWorkerBuf = "";
  let ttsReqSeq = 0;
  const ttsPending = new Map();

  function stopTtsWorker() {
    if (ttsWorker) {
      try { ttsWorker.kill(); } catch {}
      ttsWorker = null;
    }
    for (const [, p] of ttsPending) {
      clearTimeout(p.timer);
      p.reject(new Error("worker_stopped"));
    }
    ttsPending.clear();
  }

  function ensureTtsWorker() {
    if (ttsWorker && !ttsWorker.killed) return ttsWorker;
    if (!TTS_WORKER_SCRIPT) return null;
    ttsWorkerBuf = "";
    const proc = spawn("python", ["-u", TTS_WORKER_SCRIPT], { windowsHide: true });
    ttsWorker = proc;
    proc.stdout.on("data", (chunk) => {
      ttsWorkerBuf += chunk.toString("utf8");
      const lines = ttsWorkerBuf.split(/\r?\n/);
      ttsWorkerBuf = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        const p = ttsPending.get(msg.id);
        if (!p) continue;
        ttsPending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.ok && msg.audio) p.resolve(Buffer.from(msg.audio, "base64"));
        else p.reject(new Error(msg.error || "tts_failed"));
      }
    });
    proc.on("exit", () => {
      if (ttsWorker === proc) ttsWorker = null;
      for (const [, p] of ttsPending) {
        clearTimeout(p.timer);
        p.reject(new Error("worker_exit"));
      }
      ttsPending.clear();
    });
    proc.on("error", () => {
      if (ttsWorker === proc) ttsWorker = null;
    });
    return proc;
  }

  function synthWithWorker(text, voice, rateArg) {
    return new Promise((resolve, reject) => {
      const proc = ensureTtsWorker();
      if (!proc || !proc.stdin.writable) return reject(new Error("no_worker"));
      const id = ++ttsReqSeq;
      const timer = setTimeout(() => {
        if (ttsPending.has(id)) {
          ttsPending.delete(id);
          reject(new Error("tts_timeout"));
        }
      }, 9000);
      ttsPending.set(id, { resolve, reject, timer });
      try {
        proc.stdin.write(JSON.stringify({ id, text, voice, rate: rateArg }) + "\n");
      } catch (e) {
        ttsPending.delete(id);
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  async function checkEdgeTts() {
    if (edgeTtsAvailable !== null) return edgeTtsAvailable;
    return new Promise((resolve) => {
      const p = spawn("python", ["-c", "import edge_tts"], { windowsHide: true, timeout: 4000 });
      p.on("close", (code) => {
        edgeTtsAvailable = code === 0;
        if (edgeTtsAvailable) ensureTtsWorker(); // prewarm immediately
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

  app.post("/api/relay/call/start", async (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    if (currentCall && currentCall.state !== "incoming") {
      return res.json({ success: true, call: publicCall(currentCall), resumed: true });
    }
    if (currentCall && currentCall.state === "incoming") {
      return res.json({ success: true, call: acceptCurrentCall(req.remoteId || "phone"), resumed: true });
    }
    const reason = String(req.body?.reason || "Voice call with Jarvis").slice(0, 240);
    const call = {
      id: randomUUID(),
      direction: "outgoing",
      state: "connecting",
      priority: "normal",
      reason,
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
    if (req.body?.greet !== false) {
      const greeting = await generateJarvisGreeting(reason === "Voice call with Jarvis" ? "" : reason);
      if (currentCall?.id === call.id) {
        call.openingLine = greeting;
        appendTranscript("jarvis", greeting);
      }
    }
    audit("call.outgoing.started", { callId: call.id, deviceId: req.remoteId || "loopback" });
    broadcast("call.started", { call: publicCall(call) });
    res.json({ success: true, call: publicCall(call) });
  });

  app.post("/api/relay/call/trigger", async (req, res) => {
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
    const fcmResult = await fcm.sendIncomingCallPush(call);
    audit("fcm.dispatch", { callId: call.id, configured: fcmResult.configured, sent: fcmResult.sent, failed: fcmResult.failed, cleaned: fcmResult.cleaned });
    res.json({ success: true, initiated: true, call: publicCall(call), wsRecipients: wsClients.size, fcm: fcmResult });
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

  // ── Generalized Multi-Turn Context & Anaphora Resolver ───────────────────
  // Maintains structured dialogue state (`call.context.lastAction`) so ANY
  // follow-up using pronouns, repeats, corrections, or direction flips works
  // uniformly without hardcoding phrase-to-phrase pairs.
  function detectSpecialItem(text) {
    const t = String(text || "").toLowerCase();
    // Strip negative clauses ("not the pdf, clipboard" -> "clipboard")
    const positive = t.replace(/\bnot\s+(?:the\s+|my\s+|that\s+)?(?:pdf|tab|file|clipboard|download|note|link)\b/gi, " ");
    if (/\b(?:clipboard|copied text|copy buffer|clip)\b/.test(positive)) return "desktopClip";
    if (/\b(?:tab|browser tab|website|web page|webpage|current page|active page|latest page)\b/.test(positive)) return "tab";
    if (/\b(?:download|downloaded file)\b/.test(positive)) return "download";
    if (/\bpdf\b/.test(positive)) return "pdf";
    return null;
  }

  function detectDirection(text) {
    const t = String(text || "").toLowerCase();
    if (
      /\b(?:from|of|on)\s+(?:my\s+|the\s+)?(?:phone|mobile|android)\s+(?:to|onto|on)\s+(?:my\s+|the\s+)?(?:laptop|computer|pc)\b/.test(t) ||
      /\b(?:to|onto|on)\s+(?:my\s+|the\s+)?(?:laptop|computer|pc)\b/.test(t)
    ) {
      return "phone_to_laptop";
    }
    if (/\b(?:to|onto|on)\s+(?:my\s+|the\s+)?(?:phone|mobile|android)\b/.test(t)) {
      return "laptop_to_phone";
    }
    return null;
  }

  function isRepeatOrAnaphora(text) {
    const t = String(text || "").trim().toLowerCase().replace(/[.!?]+$/g, "");
    if (/^(?:please\s+)?(?:send|share|transfer|move|push|open|do|try|run|repeat)\s+(?:it|that|this|this one|that one|the new one|the same(?: one)?)(?:\s+again|\s+one more time|\s+now)?$/.test(t)) return true;
    if (/^(?:please\s+)?(?:again|one more time|do it again|try again|same again|send it over|send again|share again|resend(?: it| that)?)$/.test(t)) return true;
    if (/^(?:now\s+)?(?:send|share|transfer|move)\s+(?:it|that|this)\s+(?:to|onto|on)\s+(?:my\s+|the\s+)?(?:phone|mobile|android|laptop|computer|pc)(?:\s+again)?$/.test(t)) return true;
    return false;
  }

  function isCorrectionTurn(text) {
    return /\b(?:i meant|meant|no[,\s]+|actually|sorry[,\s]+|instead|rather|not (?:the\s+|my\s+|that\s+)?(?:pdf|tab|file|clipboard|download|note|link))\b/i.test(text);
  }

  function describeAction(action) {
    if (!action) return "";
    if (action.type === "transfer") {
      const dir = action.direction === "phone_to_laptop" ? "from phone to laptop" : "from laptop to phone";
      return `last transfer was ${action.kind} (${dir})`;
    }
    if (action.type === "app") return `last app was ${action.target || "unknown"}`;
    if (action.type === "media") return `last media/volume action was ${action.command || "playback"}`;
    if (action.type === "task") return `last watched task was ${action.label || action.taskId}`;
    return `last action was ${action.type}`;
  }

  function recordActionContext(call, action) {
    if (!call || !action) return;
    call.context = call.context || {};
    call.context.lastAction = { ...action, at: Date.now() };
    if (action.type === "transfer") call.lastTransfer = call.context.lastAction;
  }

  // Voice-triggered "call me when..." -> automatically registers a real taskWatch.
  function tryVoiceTaskWatch(text, call) {
    const clean = String(text || "").trim().replace(/^(?:hey\s+)?jarvis[,\s]+/i, "").replace(/[.!?]+$/g, "");
    const m = clean.match(
      /^(?:please\s+)?(.+?)\s+(?:and\s+)?(?:call|ring|phone)\s+me\s+(?:when|once|if|as soon as)\s+(.+)$/i
    ) || clean.match(
      /^(?:please\s+)?(?:call|ring|phone)\s+me\s+(?:when|once|if|as soon as)\s+(.+)$/i
    );
    if (!m) return null;
    const isTaskOnly = m.length === 2;
    const taskDesc = (isTaskOnly ? m[1] : m[1]).trim();
    const cond = (isTaskOnly ? m[1] : m[2]).trim();
    const label = taskDesc.replace(/^(?:watch|monitor|check|track)\s+/i, "").trim().slice(0, 120) || "Background task";
    const taskId = `voice_${Date.now()}`;
    const priority = /\bfail|error|crash|break/i.test(cond) ? "critical" : "important";
    const entry = { taskId, label, priority, condition: cond, status: "watching", createdAt: Date.now(), summary: "" };
    taskWatches.set(taskId, entry);
    recordActionContext(call, { type: "task", taskId, label, priority });
    audit("watch.created", { taskId, label, priority, via: "voice" });
    broadcast("tasks.updated", { tasks: [...taskWatches.values()].slice(0, 12) });
    return {
      kind: "watch_created",
      watch: entry,
      reply: `Understood. I'm watching ${label} and will call you when ${cond}.`,
    };
  }

  // Generalized follow-ups for non-transfer actions: apps ("close it"), volume/media ("turn it down"),
  // and tasks ("call me when that finishes").
  function resolveNonTransferFollowUp(text, call) {
    const t = String(text || "").trim().toLowerCase().replace(/[.!?]+$/g, "");
    const prev = call?.context?.lastAction;
    if (!prev) return null;
    if (prev.type === "app" && /^(?:close|quit|kill|exit|shut)\s+(?:it|that|that app|the app)$/.test(t)) {
      return { rewrite: `close ${prev.target}`, action: { type: "app", target: prev.target, verb: "close" } };
    }
    if (prev.type === "app" && /^(?:open|launch|start)\s+(?:it|that)\s+again$/.test(t)) {
      return { rewrite: `open ${prev.target}`, action: { type: "app", target: prev.target, verb: "open" } };
    }
    if (/^(?:turn it down|quieter|lower it|softer)$/.test(t) && (prev.type === "media" || prev.type === "app")) {
      return { rewrite: "volume down", action: { type: "media", command: "volume down" } };
    }
    if (/^(?:turn it up|louder|raise it)$/.test(t) && (prev.type === "media" || prev.type === "app")) {
      return { rewrite: "volume up", action: { type: "media", command: "volume up" } };
    }
    if (/^(?:call|ring)\s+me\s+when\s+(?:it|that|this)\s+(?:finishes|is done|completes|ends)$/.test(t) && prev.type !== "transfer") {
      const label = prev.label || prev.target || prev.type;
      const taskId = `voice_${Date.now()}`;
      const entry = { taskId, label, priority: "important", status: "watching", createdAt: Date.now(), summary: "" };
      taskWatches.set(taskId, entry);
      recordActionContext(call, { type: "task", taskId, label, priority: "important" });
      audit("watch.created", { taskId, label, priority: "important", via: "anaphora" });
      broadcast("tasks.updated", { tasks: [...taskWatches.values()].slice(0, 12) });
      return { directReply: `Done. I'll call you when ${label} finishes.`, kind: "watch_created", watch: entry };
    }
    return null;
  }

  function readLaptopClipboard() {
    return new Promise((resolve) => {
      const p = spawn("powershell", ["-NoProfile", "-Command", "Get-Clipboard -Raw"], { windowsHide: true, timeout: 4000 });
      let out = "";
      p.stdout.on("data", (d) => { out += d.toString("utf8"); });
      p.on("close", () => resolve(out.trim()));
      p.on("error", () => resolve(""));
    });
  }

  async function executeTransferAction(action, req, call) {
    const port = Number(process.env.JARVIS_REMOTE_PORT) || 3311;
    const phoneTarget = req.remoteId || [...devices.values()].find((d) => d.scope === "remote")?.id || "";
    const { direction, kind, payload } = action;

    // Persist structured context BEFORE dispatch so even failures can be retried with "try again".
    call.context = call.context || {};
    call.context.lastAction = { type: "transfer", direction, kind, payload: payload || null, at: Date.now() };
    call.lastTransfer = call.context.lastAction;

    // Phone -> Laptop protected OS resources
    if (direction === "phone_to_laptop" && ["pdf", "download", "desktopClip", "tab"].includes(kind)) {
      const label = kind === "desktopClip" ? "clipboard" : kind === "tab" ? "browser tab" : kind.toUpperCase();
      return {
        kind: "continuity_phone_guidance",
        reply: `I can't silently grab the ${label} from your phone because of Android privacy rules. On your phone, open Handoff or tap Share to Jarvis to send it to your laptop.`,
        view: "continuity",
      };
    }

    // Laptop -> Phone special Continuity items (always freshly observed!)
    if (direction === "laptop_to_phone" && ["tab", "desktopClip", "pdf", "download"].includes(kind)) {
      const sendBody = {
        kind,
        ...(kind === "tab" ? { open: true } : {}),
        target: phoneTarget,
        peer: phoneTarget,
      };
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/continuity/send`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(sendBody),
          signal: AbortSignal.timeout(7000),
        });
        if (r.ok) {
          const d = await r.json().catch(() => ({}));
          const title = d?.title ? ` (${d.title})` : "";
          const label = kind === "desktopClip" ? "your laptop clipboard" : kind === "tab" ? "the active browser tab" : kind === "pdf" ? "the latest PDF" : "the latest download";
          return {
            kind: `continuity_${kind}`,
            reply: `Sent ${label}${title} to your phone.`,
            handoff: d?.id || { direction, kind },
          };
        }
        const errData = await r.json().catch(() => ({}));
        if (kind === "desktopClip") {
          const clipText = await readLaptopClipboard();
          if (clipText) {
            const cr = await fetch(`http://127.0.0.1:${port}/api/continuity/send`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ kind: "clip", text: clipText, target: phoneTarget, peer: phoneTarget }),
              signal: AbortSignal.timeout(5000),
            });
            if (cr.ok) {
              const cd = await cr.json().catch(() => ({}));
              return {
                kind: "continuity_desktopClip",
                reply: "Sent your laptop clipboard to your phone.",
                handoff: cd?.id || { direction, kind: "clip" },
              };
            }
          }
          return {
            kind: "continuity_empty_clip",
            reply: "Your laptop clipboard is currently empty. Copy something on your laptop first, then ask me again.",
          };
        }
        if (errData?.error) return { kind: "continuity_error", reply: String(errData.error) };
      } catch {
        if (kind === "desktopClip") return { kind: "continuity_error", reply: "I couldn't reach your laptop clipboard right now." };
      }
      if (kind === "tab") {
        return {
          kind: "continuity_tab_error",
          reply: "I couldn't find an active browser tab with a visible address bar on your laptop. Bring your browser to the front and ask again.",
        };
      }
      return { kind: "continuity_error", reply: "Couldn't complete the Continuity transfer right now." };
    }

    // Direct text / link handoff in either direction
    if ((kind === "note" || kind === "link") && payload) {
      const dest = direction === "phone_to_laptop" ? "desktop" : "phone";
      const body = {
        kind,
        text: payload,
        title: kind === "link" ? payload.slice(0, 60) : `Note from ${dest === "desktop" ? "phone" : "laptop"}`,
        open: kind === "link",
        target: dest === "phone" ? phoneTarget : "",
        ...(dest === "phone" ? { peer: phoneTarget } : {}),
      };
      try {
        const headers = { "Content-Type": "application/json" };
        if (req.headers?.authorization) headers.Authorization = req.headers.authorization;
        const r = await fetch(`http://127.0.0.1:${port}/api/continuity/send`, {
          method: "POST",
          headers: dest === "desktop" ? headers : { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(6000),
        });
        if (r.ok) {
          return {
            kind: `continuity_${dest}`,
            reply: dest === "desktop"
              ? `Sent "${payload.slice(0, 60)}" to your laptop.`
              : `Sent "${payload.slice(0, 60)}" to your phone.`,
            handoff: { direction, kind, text: payload },
          };
        }
      } catch {}
    }

    return null;
  }

  async function tryContinuityTransfer(text, req, call) {
    const clean = String(text || "").trim().replace(/^(?:hey\s+)?jarvis[,\s]+/i, "").replace(/[.!?]+$/g, "");
    const lower = clean.toLowerCase();
    const prev = call?.context?.lastAction?.type === "transfer" ? call.context.lastAction : null;

    const repeat = isRepeatOrAnaphora(clean);
    const correction = isCorrectionTurn(clean);
    const explicitItem = detectSpecialItem(clean);
    const explicitDir = detectDirection(clean);
    const hasTransferVerb = /\b(?:send|transfer|share|move|hand ?off|push|open|put|copy|grab|give|resend)\b/.test(lower);

    // 1. Generalized follow-up resolution using `call.context.lastAction`
    if (prev && (repeat || (correction && (explicitItem || explicitDir)))) {
      const resolved = {
        type: "transfer",
        kind: explicitItem || prev.kind,
        direction: explicitDir || prev.direction || "laptop_to_phone",
        payload: explicitItem ? null : prev.payload,
      };
      return executeTransferAction(resolved, req, call);
    }

    // 2. Fresh explicit special transfer (clipboard, tab, pdf, download)
    // Always default fresh commands without an explicit direction to laptop_to_phone
    // so an earlier direction flip never leaks into a brand-new request.
    if (explicitItem && (hasTransferVerb || correction)) {
      return executeTransferAction(
        {
          type: "transfer",
          kind: explicitItem,
          direction: explicitDir || (correction && prev?.direction) || "laptop_to_phone",
        },
        req,
        call
      );
    }

    // 3. Direct arbitrary text/link handoff ("send <text/url> to my laptop/phone")
    const directMatch = clean.match(
      /^(?:please\s+)?(?:send|transfer|share|move|push|put|open)\s+(.+?)\s+(?:over\s+)?(?:to|on|with)\s+(?:my\s+|the\s+)?(laptop|computer|pc|phone|mobile|android)$/i
    );
    if (directMatch && !explicitItem) {
      const payload = directMatch[1].trim().replace(/^["']|["']$/g, "");
      const direction = /^(?:laptop|computer|pc)$/i.test(directMatch[2]) ? "phone_to_laptop" : "laptop_to_phone";
      const kind = /^https?:\/\//i.test(payload) ? "link" : "note";
      return executeTransferAction({ type: "transfer", kind, direction, payload }, req, call);
    }

    // 4. Fallback to existing continuity.command() for any remaining phrases
    if (continuity?.command && hasTransferVerb && /\b(?:phone|mobile|android|laptop|computer|pc|here|file|spotify|music|song|note|task)\b/.test(lower)) {
      try {
        const phoneTarget = req.remoteId || [...devices.values()].find((d) => d.scope === "remote")?.id || null;
        const result = await continuity.command(clean, phoneTarget);
        if (result?.reply) {
          return {
            kind: "continuity_cmd",
            reply: result.reply,
            handoff: result.handoff || null,
            view: result.view || null,
          };
        }
      } catch (err) {
        return {
          kind: "continuity_error",
          reply: String(err?.message || "Couldn't complete the Continuity transfer right now."),
        };
      }
    }
    return null;
  }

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

    // Tier 0a: instant voice resolution for any pending approval (<1 ms, never hits LLM).
    const voiceDecision = matchApprovalVoice(text);
    if (voiceDecision) {
      const latestPending = [...pendingApprovals.values()]
        .filter((a) => a.status === "pending" && a.expiresAt > Date.now())
        .sort((a, b) => b.createdAt - a.createdAt)[0];
      if (latestPending) {
        latestPending.status = voiceDecision;
        latestPending.respondedAt = Date.now();
        audit("approval.responded", { approvalId: latestPending.id, decision: voiceDecision, via: "voice" });
        broadcast("approval.resolved", { approval: latestPending });
        const reply = voiceDecision === "approved"
          ? `Approved. I will proceed with ${latestPending.title}.`
          : `Understood, denied. I will not proceed with ${latestPending.title}.`;
        appendTranscript("jarvis", reply);
        const latencyMs = Date.now() - t0;
        sendLine({ type: "meta", tier: 0, kind: "approval_" + voiceDecision, latencyMs, approval: latestPending });
        sendLine({ type: "chunk", text: reply, speakText: normalizeForSpeech(reply) });
        sendLine({ type: "done", fullText: reply, tier: 0, action: "approval_" + voiceDecision, latencyMs });
        broadcast("call.state", { state: "speaking" });
        broadcast("call.transcript", { role: "jarvis", text: reply });
        activeControllers.delete(call.id);
        return res.end();
      }
    }

    // Tier 0b: deterministic local reflex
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

    // Tier 0c: bidirectional, context-aware natural-language Continuity transfer (Laptop ↔ Phone)
    const transfer = await tryContinuityTransfer(text, req, call);
    if (transfer) {
      appendTranscript("jarvis", transfer.reply);
      const latencyMs = Date.now() - t0;
      sendLine({ type: "meta", tier: 0, kind: transfer.kind, latencyMs, handoff: transfer.handoff || null, view: transfer.view || null });
      sendLine({ type: "chunk", text: transfer.reply, speakText: normalizeForSpeech(transfer.reply) });
      sendLine({ type: "done", fullText: transfer.reply, tier: 0, action: transfer.kind, handoff: transfer.handoff || null, latencyMs });
      broadcast("call.state", { state: "speaking" });
      broadcast("call.transcript", { role: "jarvis", text: transfer.reply });
      audit("call.continuity", { callId: call.id, kind: transfer.kind, latencyMs });
      activeControllers.delete(call.id);
      return res.end();
    }

    // Tier 0f: Jarvis Portal voice commands ("bring my phone here", "open portal", "open WhatsApp on my phone", etc.)
    async function tryPortalVoice(text) {
      if (!portal) return null;
      const t = String(text || "").trim().replace(/^(?:hey\s+)?jarvis[,\s]+/i, "").replace(/[.!?]+$/g, "").toLowerCase();
      if (/^(?:bring my phone here|open portal|show my phone|start portal|launch portal|mirror my phone)$/.test(t)) {
        const r = await portal.startSession();
        return { kind: "portal_open", reply: r.ok ? "Jarvis Portal is open on your laptop." : (r.error || "Could not open Portal.") };
      }
      if (/^(?:close portal|stop portal|hide my phone|disconnect portal|stop mirroring)$/.test(t)) {
        portal.stopSession();
        return { kind: "portal_close", reply: "Portal closed." };
      }
      if (/^(?:reconnect my phone|reconnect portal)$/.test(t)) {
        portal.stopSession();
        const r = await portal.startSession();
        return { kind: "portal_reconnect", reply: r.ok ? "Reconnected your phone to Portal." : (r.error || "Could not reconnect Portal.") };
      }
      if (/^(?:switch to landscape|rotate phone|landscape mode)$/.test(t)) {
        const r = await portal.runAction({ action: t.includes("landscape") ? "landscape" : "rotate" });
        return { kind: "portal_rotate", reply: r.ok ? `Phone rotated to ${r.rotation}.` : (r.error || "Could not rotate phone.") };
      }
      if (/^(?:switch to portrait|portrait mode)$/.test(t)) {
        const r = await portal.runAction({ action: "portrait" });
        return { kind: "portal_rotate", reply: r.ok ? "Phone rotated to portrait." : (r.error || "Could not rotate phone.") };
      }
      if (/^(?:take a screenshot of my phone|screenshot my phone|phone screenshot)$/.test(t)) {
        const r = await portal.runAction({ action: "screenshot" });
        return { kind: "portal_screenshot", reply: r.ok ? `Captured phone screenshot: ${r.fileName}.` : (r.error || "Could not capture phone screenshot.") };
      }
      const openPhoneApp = t.match(/^(?:open|launch)\s+([a-z0-9 ]{2,30})\s+on\s+(?:my\s+)?phone$/);
      if (openPhoneApp) {
        const r = await portal.runAction({ action: "open_app", app: openPhoneApp[1].trim() });
        return { kind: "portal_open_app", reply: r.ok ? `Opened ${openPhoneApp[1].trim()} on your phone.` : (r.error || "Could not open app on phone.") };
      }
      return null;
    }

    const portalRes = await tryPortalVoice(text);
    if (portalRes) {
      appendTranscript("jarvis", portalRes.reply);
      const latencyMs = Date.now() - t0;
      sendLine({ type: "meta", tier: 0, kind: portalRes.kind, latencyMs });
      sendLine({ type: "chunk", text: portalRes.reply, speakText: normalizeForSpeech(portalRes.reply) });
      sendLine({ type: "done", fullText: portalRes.reply, tier: 0, action: portalRes.kind, latencyMs });
      broadcast("call.state", { state: "speaking" });
      broadcast("call.transcript", { role: "jarvis", text: portalRes.reply });
      activeControllers.delete(call.id);
      return res.end();
    }

    // Tier 0d: voice-triggered "call me when..." -> registers a real taskWatch
    const voiceWatch = tryVoiceTaskWatch(text, call);
    if (voiceWatch) {
      appendTranscript("jarvis", voiceWatch.reply);
      const latencyMs = Date.now() - t0;
      sendLine({ type: "meta", tier: 0, kind: voiceWatch.kind, latencyMs, watch: voiceWatch.watch });
      sendLine({ type: "chunk", text: voiceWatch.reply, speakText: normalizeForSpeech(voiceWatch.reply) });
      sendLine({ type: "done", fullText: voiceWatch.reply, tier: 0, action: voiceWatch.kind, watch: voiceWatch.watch, latencyMs });
      broadcast("call.state", { state: "speaking" });
      broadcast("call.transcript", { role: "jarvis", text: voiceWatch.reply });
      activeControllers.delete(call.id);
      return res.end();
    }

    // ── Safe Graceful App Close (NEVER force-kills, exact-match only) ──────
    function closeDesktopApp(appName) {
      const raw = String(appName || "").trim().replace(/[.!?]+$/g, "");
      if (!raw || raw.length > 60) return Promise.resolve({ ok: false, reason: "Invalid app name." });
      const aliases = {
        "vs code": "Code",
        "vscode": "Code",
        "visual studio code": "Code",
        "code": "Code",
        "visual studio": "devenv",
        "chrome": "chrome",
        "google chrome": "chrome",
        "edge": "msedge",
        "microsoft edge": "msedge",
        "brave": "brave",
        "firefox": "firefox",
        "notepad": "notepad",
        "calc": "CalculatorApp",
        "calculator": "CalculatorApp",
        "paint": "mspaint",
        "terminal": "WindowsTerminal",
        "windows terminal": "WindowsTerminal",
        "powershell": "powershell",
        "cmd": "cmd",
        "explorer": "explorer",
        "file explorer": "explorer",
        "spotify": "Spotify",
        "discord": "Discord",
        "slack": "slack",
        "telegram": "Telegram",
        "whatsapp": "WhatsApp",
        "word": "WINWORD",
        "excel": "EXCEL",
        "powerpoint": "POWERPNT",
      };
      const key = raw.toLowerCase();
      const hasAlias = Object.prototype.hasOwnProperty.call(aliases, key);
      const targetProc = hasAlias ? aliases[key] : raw.replace(/\s+/g, "");
      const escProc = targetProc.replace(/'/g, "''");
      const escTitle = raw.replace(/'/g, "''").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

      // Exact ProcessName match only — never substring-match ProcessName (avoids hitting unrelated apps).
      // Window-title fallback only runs when no exact alias matched, using word boundaries.
      const ps = [
        "$ErrorActionPreference='SilentlyContinue'",
        `$byName = @(Get-Process -Name '${escProc}' | Where-Object { $_.Id -ne $PID })`,
        hasAlias
          ? "$targets = @($byName | Sort-Object Id -Unique)"
          : `$byTitle = @(Get-Process | Where-Object { $_.MainWindowTitle -and ($_.MainWindowTitle -match '\\b${escTitle}\\b') -and $_.Id -ne $PID }); $targets = @($byName + $byTitle | Sort-Object Id -Unique)`,
        "if ($targets.Count -eq 0) { Write-Output 'NOT_FOUND'; exit 0 }",
        "$windowed = @($targets | Where-Object { $_.MainWindowHandle -ne 0 })",
        "if ($windowed.Count -eq 0) { Write-Output 'NO_WINDOW'; exit 0 }",
        "foreach ($p in $windowed) { [void]$p.CloseMainWindow() }",
        // Wait up to 2.2s for graceful exit only; never forcibly terminate processes.
        "$deadline = (Get-Date).AddMilliseconds(2200)",
        "do { Start-Sleep -Milliseconds 200; $still = @($windowed | Where-Object { -not $_.HasExited }) } while ($still.Count -gt 0 -and (Get-Date) -lt $deadline)",
        "if ($still.Count -eq 0) { Write-Output ('CLOSED:' + $windowed.Count); exit 0 }",
        "$prompt = @($still | Where-Object { $_.Refresh(); $_.MainWindowTitle -match '(\\*|save|unsaved|confirm|discard|do you want)' })",
        "if ($prompt.Count -gt 0) { Write-Output ('STILL_RUNNING_PROMPT:' + $still.Count) } else { Write-Output ('STILL_RUNNING:' + $still.Count) }",
      ].join("; ");

      return new Promise((resolve) => {
        const p = spawn("powershell", ["-NoProfile", "-Command", ps], { windowsHide: true, timeout: 8000 });
        let out = "";
        p.stdout.on("data", (d) => { out += d.toString("utf8"); });
        p.on("close", () => {
          const s = out.trim();
          if (s.startsWith("CLOSED:")) resolve({ ok: true, count: Number(s.split(":")[1]) || 1, label: raw });
          else if (s === "NOT_FOUND") resolve({ ok: false, notFound: true, label: raw });
          else if (s === "NO_WINDOW") resolve({ ok: false, noWindow: true, label: raw });
          else if (s.startsWith("STILL_RUNNING_PROMPT:")) resolve({ ok: false, unsavedPrompt: true, label: raw });
          else resolve({ ok: false, label: raw, detail: s || "Could not verify exit." });
        });
        p.on("error", () => resolve({ ok: false, label: raw, detail: "Process check unavailable." }));
      });
    }

    // Tier 0e: generalized non-transfer follow-ups (apps, volume/media, tasks)
    let routedText = text;
    const followUp = resolveNonTransferFollowUp(text, call);
    if (followUp?.directReply) {
      appendTranscript("jarvis", followUp.directReply);
      const latencyMs = Date.now() - t0;
      sendLine({ type: "meta", tier: 0, kind: followUp.kind, latencyMs, watch: followUp.watch || null });
      sendLine({ type: "chunk", text: followUp.directReply, speakText: normalizeForSpeech(followUp.directReply) });
      sendLine({ type: "done", fullText: followUp.directReply, tier: 0, action: followUp.kind, latencyMs });
      broadcast("call.state", { state: "speaking" });
      broadcast("call.transcript", { role: "jarvis", text: followUp.directReply });
      activeControllers.delete(call.id);
      return res.end();
    }
    if (followUp?.rewrite) {
      routedText = followUp.rewrite;
      if (followUp.action) recordActionContext(call, followUp.action);
    }

    // Verified close intercept: handles both explicit ("close vscode") and resolved anaphora ("close it")
    const closeMatch = routedText.match(/^(?:hey\s+jarvis[,\s]+)?(?:please\s+)?(?:close|quit|exit|kill|shut(?:\s+down)?)\s+(?:the\s+)?([a-z0-9 ._-]{2,40})[.!?]*$/i);
    if (closeMatch && !/^(?:call|this call|the call|phone|laptop|computer|pc|system)$/i.test(closeMatch[1].trim())) {
      const targetApp = closeMatch[1].trim();
      const closed = await closeDesktopApp(targetApp);
      recordActionContext(call, { type: "app", target: targetApp, verb: "close" });
      const reply = closed.ok
        ? `Closed ${targetApp} gracefully and verified it exited.`
        : closed.notFound
        ? `${targetApp} doesn't appear to be running.`
        : closed.noWindow
        ? `${targetApp} is running without a visible window, so I didn't force-close it.`
        : closed.unsavedPrompt
        ? `${targetApp} is still open—it looks like there is an unsaved-work prompt. I did not force-close it.`
        : `I asked ${targetApp} to close gracefully, but it is still running. I did not force-close it.`;
      appendTranscript("jarvis", reply);
      const latencyMs = Date.now() - t0;
      sendLine({ type: "meta", tier: 0, kind: closed.ok ? "app_closed" : "app_close_failed", latencyMs, verified: closed.ok });
      sendLine({ type: "chunk", text: reply, speakText: normalizeForSpeech(reply) });
      sendLine({ type: "done", fullText: reply, tier: 0, action: closed.ok ? "app_closed" : "app_close_failed", verified: closed.ok, latencyMs });
      broadcast("call.state", { state: "speaking" });
      broadcast("call.transcript", { role: "jarvis", text: reply });
      activeControllers.delete(call.id);
      return res.end();
    }

    if (!followUp?.rewrite) {
      const appMatch = text.match(/^(?:hey\s+jarvis[,\s]+)?(?:open|launch|start|close|quit)\s+([a-z0-9 ._-]{2,40})[.!?]*$/i);
      if (appMatch) {
        const verb = /^(?:close|quit)/i.test(text) ? "close" : "open";
        recordActionContext(call, { type: "app", target: appMatch[1].trim(), verb });
      } else if (/\b(?:volume|louder|quieter|pause|resume|play|next track|previous track|mute)\b/i.test(text)) {
        recordActionContext(call, { type: "media", command: text.slice(0, 60) });
      }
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
          text: routedText,
          target: req.body?.target === "orb" ? "orb" : "command",
        }),
        signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(8000)]),
      });
      const data = await r.json().catch(() => null);
      if (ctrl.signal.aborted) {
        sendLine({ type: "cancelled" });
        return res.end();
      }
      let replyText = String(data?.reply || "").trim();
      let firstTokenMs = null;
      let firstSentenceMs = null;
      let streamedChunks = 0;

      if (!replyText && data?.chat) {
        const ctxNote = call?.context?.lastAction ? ` [Call state: ${describeAction(call.context.lastAction)}]` : "";
        const honestyNote = " [System: You are answering a conversational phone turn. No OS command was executed for this message. NEVER claim you opened an app, closed an app, played media, or executed an action on the laptop.]";
        const recent = (call.transcript || []).slice(-10).map((t) => ({
          role: t.role === "jarvis" ? "assistant" : "user",
          content: t.text,
        }));
        if (recent.length > 0) {
          recent[recent.length - 1] = {
            ...recent[recent.length - 1],
            content: `${recent[recent.length - 1].content}${ctxNote}${honestyNote}`,
          };
        }
        const chatRes = await fetch(`${APP_BASE}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: recent,
            channel: "phone",
            stream: true,
          }),
          signal: ctrl.signal,
        });

        const ctype = String(chatRes.headers.get("content-type") || "").toLowerCase();
        if (chatRes.body && (ctype.includes("event-stream") || ctype.includes("text/plain"))) {
          const reader = chatRes.body.getReader();
          const dec = new TextDecoder();
          let sseBuf = "";
          let tokenBuf = "";
          let fullAcc = "";
          let sentSpeaking = false;

          const emitChunk = (piece) => {
            const cleanPiece = piece
              .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "")
              .replace(/<function=[\s\S]*?<\/function>/gi, "")
              .replace(/<\/?(?:parameter|tool_call|function)[^>]*>/gi, "")
              .trim();
            if (!cleanPiece) return;
            if (!sentSpeaking) {
              sentSpeaking = true;
              firstSentenceMs = Date.now() - t0;
              call.state = "speaking";
              broadcast("call.state", { state: "speaking" });
              sendLine({ type: "meta", tier: 1, latencyMs: firstSentenceMs, firstTokenMs, firstSentenceMs, streaming: true });
            }
            streamedChunks += 1;
            sendLine({
              type: "chunk",
              seq: streamedChunks,
              text: cleanPiece,
              speakText: normalizeForSpeech(cleanPiece),
              atMs: Date.now() - t0,
            });
          };

          while (true) {
            const { done, value } = await reader.read();
            if (done || ctrl.signal.aborted) break;
            sseBuf += dec.decode(value, { stream: true });
            const lines = sseBuf.split(/\r?\n/);
            sseBuf = lines.pop() || "";
            for (const line of lines) {
              if (!line.startsWith("data:")) continue;
              const payload = line.slice(5).trim();
              if (!payload || payload === "[DONE]") continue;
              try {
                const j = JSON.parse(payload);
                const d = j.choices?.[0]?.delta?.content ?? j.content;
                if (typeof d === "string" && d) {
                  if (firstTokenMs === null) firstTokenMs = Date.now() - t0;
                  tokenBuf += d;
                  fullAcc += d;
                  const popped = popReadySentences(tokenBuf);
                  tokenBuf = popped.rest;
                  for (const s of popped.ready) emitChunk(s);
                }
              } catch {}
            }
          }
          if (ctrl.signal.aborted) {
            sendLine({ type: "cancelled" });
            return res.end();
          }
          if (tokenBuf.trim()) emitChunk(tokenBuf);
          replyText = fullAcc
            .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "")
            .replace(/<function=[\s\S]*?<\/function>/gi, "")
            .replace(/<\/?(?:parameter|tool_call|function)[^>]*>/gi, "")
            .trim()
            .slice(0, 700);
        } else {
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
      }
      if (!replyText) {
        replyText = "I heard you, Dhruv, but the desktop intelligence returned no reply just now.";
      }

      if (streamedChunks === 0) {
        const spokenFull = shapeForSpeech(replyText);
        const sentences = splitSentences(spokenFull);
        const firstMs = Date.now() - t0;
        firstSentenceMs = firstMs;
        sendLine({ type: "meta", tier: 1, latencyMs: firstMs, firstTokenMs, firstSentenceMs, power: data?.power || null, view: data?.view || null });
        call.state = "speaking";
        broadcast("call.state", { state: "speaking" });

        for (const sentence of sentences) {
          if (ctrl.signal.aborted) {
            sendLine({ type: "cancelled" });
            return res.end();
          }
          streamedChunks += 1;
          sendLine({ type: "chunk", seq: streamedChunks, text: sentence, speakText: sentence, atMs: Date.now() - t0 });
        }
      }
      appendTranscript("jarvis", replyText);
      broadcast("call.transcript", { role: "jarvis", text: replyText });
      const totalMs = Date.now() - t0;
      sendLine({ type: "done", fullText: replyText, tier: 1, latencyMs: totalMs, firstTokenMs, firstSentenceMs, chunks: streamedChunks });
      audit("call.turn", { callId: call.id, tier: 1, latencyMs: totalMs, firstTokenMs, firstSentenceMs });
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

    try {
      const audioBuf = await synthWithWorker(text, voice, rateArg);
      res.writeHead(200, {
        "Content-Type": "audio/mpeg",
        "Content-Length": audioBuf.length,
        "Cache-Control": "no-store",
        "X-Relay-TTS-Engine": "edge-tts-warm",
      });
      return res.end(audioBuf);
    } catch {
      if (!res.headersSent) return res.status(204).set("X-Relay-TTS-Fallback", "native").end();
    }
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
      "batterySaver", "reducedMotion", "suppressWhenActive",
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
    if (typeof b.pitch === "number" && b.pitch >= 0.75 && b.pitch <= 1.25) {
      next.pitch = Number(b.pitch.toFixed(2));
    }
    if (typeof b.nativeVoice === "string") {
      next.nativeVoice = b.nativeVoice.slice(0, 120);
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

  app.get("/api/relay/fcm/status", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    res.json({ success: true, ...fcm.status() });
  });

  app.post("/api/relay/fcm/register", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    const deviceId = req.remoteId || String(req.body?.deviceId || "loopback");
    const result = fcm.register(deviceId, req.body?.token);
    if (!result.ok) return res.status(400).json({ success: false, error: result.error });
    audit("fcm.registered", { deviceId, refreshed: result.refreshed, tokenCount: result.tokenCount });
    res.json({ success: true, ...result, fcmConfigured: fcm.status().configured });
  });

  app.post("/api/relay/fcm/unregister", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    const deviceId = req.remoteId || String(req.body?.deviceId || "loopback");
    const result = fcm.unregister(deviceId);
    audit("fcm.unregistered", { deviceId, removed: result.removed });
    res.json({ success: true, ...result });
  });

  app.get("/api/relay/audit", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    res.json({ success: true, audit: auditLog.slice(0, 100) });
  });

  // ── Smart Presence Gating ─────────────────────────────────────────────────
  app.post("/api/relay/presence", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    lastDesktopActivityAt = Number(req.body?.activeAt) || Date.now();
    res.json({ success: true, lastDesktopActivityAt });
  });

  // ── Task-Completion Callback Watch ("Call me when done") ──────────────────
  app.post("/api/relay/call/watch", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    const taskId = String(req.body?.taskId || "").trim().slice(0, 120);
    const label = String(req.body?.label || "Background task").slice(0, 200);
    const priority = PRIORITY_VALUES.has(req.body?.priority) ? req.body.priority : "important";
    if (!taskId) return res.status(400).json({ success: false, error: "Missing taskId" });
    const entry = { taskId, label, priority, status: "watching", createdAt: Date.now(), summary: "" };
    taskWatches.set(taskId, entry);
    audit("watch.created", { taskId, label, priority });
    broadcast("tasks.updated", { tasks: [...taskWatches.values()].slice(0, 12) });
    res.json({ success: true, watch: entry });
  });

  app.post("/api/relay/call/resolve-watch", async (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    const taskId = String(req.body?.taskId || "").trim().slice(0, 120);
    const watch = taskWatches.get(taskId);
    if (!watch) return res.status(404).json({ success: false, error: "No watch for taskId" });
    if (watch.status !== "watching") {
      return res.json({ success: true, initiated: false, reason: "Watch already resolved", watch });
    }
    const status = req.body?.status === "failed" ? "failed" : "completed";
    const summary = String(req.body?.summary || `${watch.label} ${status}.`).slice(0, 400);
    watch.status = status;
    watch.summary = summary;
    watch.resolvedAt = Date.now();
    broadcast("tasks.updated", { tasks: [...taskWatches.values()].slice(0, 12) });

    const priority = status === "failed" ? "critical" : watch.priority;
    const decision = shouldAllowProactiveCall({ priority, dedupKey: `watch:${taskId}` });
    if (!decision.allow) {
      audit("watch.suppressed", { taskId, reason: decision.reason });
      return res.json({ success: true, initiated: false, notifiedOnly: true, reason: decision.reason, watch });
    }
    if (currentCall) {
      return res.json({ success: true, initiated: false, busy: true, watch });
    }
    dedupMap.set(`watch:${taskId}`, Date.now());
    const call = {
      id: randomUUID(),
      direction: "incoming",
      state: "incoming",
      priority,
      reason: watch.label,
      taskId,
      openingLine: summary,
      startedAt: Date.now(),
      answeredAt: null,
      transcript: [],
      followUps: [],
      lastJarvisText: "",
    };
    currentCall = call;
    ringTimer = setTimeout(() => {
      if (currentCall?.id === call.id && currentCall.state === "incoming") {
        finalizeCall("missed", "No answer before ring timeout");
      }
    }, RING_TIMEOUT_MS);
    ringTimer.unref?.();
    audit("watch.called", { taskId, callId: call.id, status });
    broadcast("call.incoming", { call: publicCall(call) });
    const fcmResult = await fcm.sendIncomingCallPush(call);
    res.json({ success: true, initiated: true, call: publicCall(call), watch, fcm: fcmResult });
  });

  app.get("/api/relay/tasks", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    res.json({
      success: true,
      tasks: [...taskWatches.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 20),
      pendingApprovals: [...pendingApprovals.values()].filter((a) => a.status === "pending" && a.expiresAt > Date.now()),
    });
  });

  // ── In-Call Approval Requests (Never auto-approved by active call) ────────
  app.post("/api/relay/approval", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    const title = String(req.body?.title || "Approval required").slice(0, 140);
    const detail = String(req.body?.detail || "").slice(0, 400);
    const actionKind = String(req.body?.actionKind || "sensitive_action").slice(0, 60);
    const ttl = Math.min(300_000, Math.max(15_000, Number(req.body?.expiresInMs) || 120_000));
    const entry = {
      id: randomUUID(),
      title,
      detail,
      actionKind,
      status: "pending",
      createdAt: Date.now(),
      expiresAt: Date.now() + ttl,
    };
    pendingApprovals.set(entry.id, entry);
    audit("approval.requested", { approvalId: entry.id, actionKind, title });
    broadcast("approval.required", { approval: entry });
    res.json({ success: true, approval: entry });
  });

  app.post("/api/relay/approval/:id/respond", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    const entry = pendingApprovals.get(req.params.id);
    if (!entry) return res.status(404).json({ success: false, error: "Approval not found" });
    if (entry.expiresAt <= Date.now()) {
      entry.status = "expired";
      return res.status(410).json({ success: false, error: "Approval expired" });
    }
    const decision = req.body?.approved === true ? "approved" : "denied";
    entry.status = decision;
    entry.respondedAt = Date.now();
    audit("approval.responded", { approvalId: entry.id, decision });
    broadcast("approval.resolved", { approval: entry });
    res.json({ success: true, approval: entry });
  });

  return {
    handleUpgrade,
    broadcast,
    normalizeForSpeech,
    shapeForSpeech,
    tryLocalReflex,
    getStatus: () => ({ call: publicCall(currentCall), clients: wsClients.size }),
    closeAll: () => {
      clearCallTimers();
      stopTtsWorker();
      for (const ctrl of activeControllers.values()) ctrl.abort();
      for (const client of wsClients.values()) {
        try { client.ws.terminate(); } catch {}
      }
      wsClients.clear();
    },
  };
}

module.exports = { mount, normalizeForSpeech, shapeForSpeech, tryLocalReflex };
