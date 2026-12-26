// Optional zero-cost Firebase Cloud Messaging (HTTP v1 API) push helper for JARVIS Relay.
// Zero new npm dependencies: uses Node's built-in crypto (RS256 JWT) + global fetch.
//
// Server credentials MUST live only on the laptop (never in the APK, never committed):
//   Set GOOGLE_APPLICATION_CREDENTIALS or JARVIS_FCM_SERVICE_ACCOUNT to the path
//   of the Firebase service-account JSON file.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function base64url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function createFcmManager(dataDir) {
  const tokensFile = path.join(dataDir, ".jarvis-relay-fcm-tokens.json");
  let tokenStore = {};
  try {
    const raw = JSON.parse(fs.readFileSync(tokensFile, "utf8"));
    if (raw && typeof raw === "object") tokenStore = raw;
  } catch {
    tokenStore = {};
  }

  let cachedAccessToken = null;
  let cachedTokenExpiry = 0;

  function persist() {
    try {
      fs.writeFileSync(tokensFile, JSON.stringify(tokenStore, null, 2));
    } catch (e) {
      console.warn("[RelayFCM] failed to persist token store:", e.message);
    }
  }

  function serviceAccountPath() {
    return process.env.JARVIS_FCM_SERVICE_ACCOUNT || process.env.GOOGLE_APPLICATION_CREDENTIALS || "";
  }

  function loadServiceAccount() {
    const p = serviceAccountPath();
    if (!p || !fs.existsSync(p)) return null;
    try {
      const sa = JSON.parse(fs.readFileSync(p, "utf8"));
      if (sa.project_id && sa.client_email && sa.private_key) return sa;
      return null;
    } catch {
      return null;
    }
  }

  function status() {
    const sa = loadServiceAccount();
    const entries = Object.values(tokenStore);
    return {
      configured: Boolean(sa),
      projectId: sa?.project_id || null,
      tokenCount: entries.length,
      devices: entries.map((e) => ({
        deviceId: e.deviceId,
        updatedAt: e.updatedAt,
        tokenTail: String(e.token || "").slice(-8),
      })),
    };
  }

  function register(deviceId, token) {
    const id = String(deviceId || "default").slice(0, 120);
    const clean = String(token || "").trim().slice(0, 400);
    if (!clean) return { ok: false, error: "Missing token" };
    // Token refresh: remove any stale mapping using the same token on another key
    for (const [k, entry] of Object.entries(tokenStore)) {
      if (k !== id && entry.token === clean) delete tokenStore[k];
    }
    const refreshed = Boolean(tokenStore[id] && tokenStore[id].token !== clean);
    tokenStore[id] = { deviceId: id, token: clean, updatedAt: new Date().toISOString() };
    persist();
    return { ok: true, deviceId: id, refreshed, tokenCount: Object.keys(tokenStore).length };
  }

  function unregister(deviceId) {
    const id = String(deviceId || "default").slice(0, 120);
    const existed = Boolean(tokenStore[id]);
    delete tokenStore[id];
    persist();
    return { ok: true, removed: existed, tokenCount: Object.keys(tokenStore).length };
  }

  async function getAccessToken(sa) {
    if (cachedAccessToken && Date.now() < cachedTokenExpiry - 60_000) {
      return cachedAccessToken;
    }
    const now = Math.floor(Date.now() / 1000);
    const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claims = base64url(
      JSON.stringify({
        iss: sa.client_email,
        scope: "https://www.googleapis.com/auth/firebase.messaging",
        aud: sa.token_uri || "https://oauth2.googleapis.com/token",
        iat: now,
        exp: now + 3600,
      })
    );
    const signingInput = `${header}.${claims}`;
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(signingInput);
    const signature = base64url(signer.sign(sa.private_key));
    const assertion = `${signingInput}.${signature}`;

    const res = await fetch(sa.token_uri || "https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      throw new Error(`FCM OAuth token exchange failed (HTTP ${res.status})`);
    }
    const json = await res.json();
    cachedAccessToken = json.access_token;
    cachedTokenExpiry = Date.now() + (Number(json.expires_in) || 3600) * 1000;
    return cachedAccessToken;
  }

  async function sendIncomingCallPush(call) {
    const sa = loadServiceAccount();
    const entries = Object.values(tokenStore);
    if (!sa) {
      return {
        configured: false,
        sent: 0,
        failed: 0,
        cleaned: 0,
        reason: "FCM service account not configured on laptop; falling back to WebSocket/polling.",
      };
    }
    if (entries.length === 0) {
      return {
        configured: true,
        sent: 0,
        failed: 0,
        cleaned: 0,
        reason: "No FCM device tokens registered; falling back to WebSocket/polling.",
      };
    }

    let accessToken;
    try {
      accessToken = await getAccessToken(sa);
    } catch (err) {
      return {
        configured: true,
        sent: 0,
        failed: entries.length,
        cleaned: 0,
        reason: String(err?.message || err),
      };
    }

    let sent = 0;
    let failed = 0;
    let cleaned = 0;
    const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;

    for (const entry of entries) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            message: {
              token: entry.token,
              android: {
                priority: "HIGH",
                ttl: "45s",
              },
              data: {
                type: "relay.incoming",
                callId: String(call.id || ""),
                reason: String(call.reason || "Jarvis is calling").slice(0, 200),
                priority: String(call.priority || "important"),
                openingLine: String(call.openingLine || "").slice(0, 300),
                at: String(Date.now()),
              },
            },
          }),
          signal: AbortSignal.timeout(6000),
        });
        if (res.ok) {
          sent += 1;
        } else {
          const text = await res.text().catch(() => "");
          if (res.status === 404 || res.status === 410 || /UNREGISTERED|INVALID_ARGUMENT/i.test(text)) {
            delete tokenStore[entry.deviceId];
            cleaned += 1;
          }
          failed += 1;
        }
      } catch {
        failed += 1;
      }
    }
    if (cleaned > 0) persist();
    return { configured: true, sent, failed, cleaned };
  }

  return { status, register, unregister, sendIncomingCallPush };
}

module.exports = { createFcmManager };
