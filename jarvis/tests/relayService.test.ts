import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const express = require("express");
import WebSocket from "ws";

// Isolate persisted history/prefs in a temp dir so tests never touch repo state.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-relay-test-"));
process.env.JARVIS_RELAY_DATA_DIR = tmpDir;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const relayModule = require("../src/lib/os/relayService.cjs");

async function run() {
  const app = express();
  app.use(express.json());

  const pairedToken = "test-device-token-123456";
  const devices = new Map([
    [pairedToken, { id: "dev_s24u", scope: "remote", pairedAt: new Date().toISOString() }],
  ]);

  // Simulate remoteBroker bearer auth middleware for remote clients
  app.use((req: any, _res: any, next: any) => {
    const bearer = String(req.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (bearer && devices.get(bearer)?.scope === "remote") {
      req.remoteId = devices.get(bearer)!.id;
    } else {
      req.remoteId = null;
    }
    next();
  });

  const origins = new Set(["https://localhost", "http://localhost"]);
  const relay = relayModule.mount(app, { devices, origins });

  const server = http.createServer(app);
  server.on("upgrade", (req, socket, head) => {
    relay.handleUpgrade(req, socket, head);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;
  const authHeaders = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${pairedToken}`,
  };

  try {
    // 1. Speech normalization check
    const norm = relayModule.normalizeForSpeech("Check the **API** URL for TypeScript and JSON on JARVIS.");
    assert.ok(norm.includes("A P I"), `Expected API normalization, got: ${norm}`);
    assert.ok(norm.includes("U R L"), `Expected URL normalization, got: ${norm}`);
    assert.ok(norm.includes("jay-son"), `Expected JSON normalization, got: ${norm}`);
    assert.ok(norm.includes("Type Script"), `Expected TypeScript normalization, got: ${norm}`);
    assert.ok(!norm.includes("**"), "Markdown should be stripped");

    // 2. Unauthorized external origin must be rejected
    const unauth = await fetch(`${base}/api/relay/status`, {
      headers: { Origin: "https://evil.example.com" },
    });
    assert.equal(unauth.status, 403, "Unauthorized origin must return 403");

    // 3. Mint ticket & connect WebSocket
    const ticketRes = await fetch(`${base}/api/relay/ticket`, {
      method: "POST",
      headers: authHeaders,
      body: "{}",
    });
    assert.equal(ticketRes.status, 200);
    const { ticket, path: wsPath } = await ticketRes.json();
    assert.ok(ticket && wsPath === "/ws/relay");

    const wsMessages: any[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => {
        ws.send(JSON.stringify({ ticket }));
      });
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        wsMessages.push(msg);
        if (msg.type === "relay.ready") resolve();
      });
      ws.once("error", reject);
    });
    assert.equal(wsMessages[0].type, "relay.ready");

    // 4. Ticket replay must fail
    const wsReplay = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
    const replayCode = await new Promise<number>((resolve) => {
      wsReplay.once("open", () => wsReplay.send(JSON.stringify({ ticket })));
      wsReplay.once("close", (code) => resolve(code));
    });
    assert.equal(replayCode, 4001, "Replayed ticket must be rejected with 4001");

    // 5. Outgoing call start
    const startRes = await fetch(`${base}/api/relay/call/start`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ reason: "Check build status" }),
    });
    const startData = await startRes.json();
    assert.equal(startData.success, true);
    assert.equal(startData.call.direction, "outgoing");
    assert.equal(startData.call.state, "connected");

    // 6. Tier 0 local reflex turn (status + mute + end_call)
    const statusTurn = await fetch(`${base}/api/relay/turn`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ text: "What's the task status?" }),
    });
    const statusLines = (await statusTurn.text()).trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(statusLines[0].tier, 0);
    assert.equal(statusLines[0].kind, "status");

    const endTurn = await fetch(`${base}/api/relay/turn`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ text: "End the call" }),
    });
    const endLines = (await endTurn.text()).trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(endLines.at(-1).action, "end_call");

    // 7. History recorded the ended call
    const histRes = await fetch(`${base}/api/relay/history`, { headers: authHeaders });
    const histData = await histRes.json();
    assert.equal(histData.history.length, 1);
    assert.equal(histData.history[0].status, "ended");

    // 8. Proactive incoming call trigger + deduplication cooldown
    const trig1 = await fetch(`${base}/api/relay/call/trigger`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        priority: "critical",
        reason: "Build finished with 2 failing tests",
        openingLine: "Dhruv, twenty-eight tests passed, two failed.",
        dedupKey: "build-42",
      }),
    });
    const t1 = await trig1.json();
    assert.equal(t1.initiated, true);
    assert.equal(t1.call.state, "incoming");

    // Check incoming-poll reports the incoming call (used by Android BackgroundInbox)
    const pollRes = await fetch(`${base}/api/relay/incoming-poll`, { headers: authHeaders });
    const pollData = await pollRes.json();
    assert.equal(pollData.incoming.id, t1.call.id);

    // Accept & interrupt & decline/end
    const accRes = await fetch(`${base}/api/relay/call/accept`, { method: "POST", headers: authHeaders, body: "{}" });
    assert.equal((await accRes.json()).call.state, "connected");

    const intRes = await fetch(`${base}/api/relay/call/interrupt`, { method: "POST", headers: authHeaders, body: "{}" });
    assert.equal((await intRes.json()).interrupted, true);

    await fetch(`${base}/api/relay/call/end`, { method: "POST", headers: authHeaders, body: "{}" });

    // Duplicate dedupKey inside cooldown must be suppressed
    const trigDup = await fetch(`${base}/api/relay/call/trigger`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ priority: "critical", reason: "Build finished again", dedupKey: "build-42" }),
    });
    const td = await trigDup.json();
    assert.equal(td.initiated, false);
    assert.equal(td.notifiedOnly, true);

    // 9. Low-priority trigger is notification-only (never calls)
    const trigLow = await fetch(`${base}/api/relay/call/trigger`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ priority: "low", reason: "Routine backup finished" }),
    });
    assert.equal((await trigLow.json()).initiated, false);

    // 10. Nonce replay protection
    const n1 = await fetch(`${base}/api/relay/status`, {
      headers: { ...authHeaders, "X-Relay-Nonce": "unique-nonce-999" },
    });
    assert.equal(n1.status, 200);
    const n2 = await fetch(`${base}/api/relay/status`, {
      headers: { ...authHeaders, "X-Relay-Nonce": "unique-nonce-999" },
    });
    assert.equal(n2.status, 409, "Replayed nonce must return 409");

    // 11. Prefs update validation
    const prefsRes = await fetch(`${base}/api/relay/prefs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ speakingRate: 1.15, batterySaver: true, voice: "en-GB-RyanNeural" }),
    });
    const prefsData = await prefsRes.json();
    assert.equal(prefsData.prefs.speakingRate, 1.15);
    assert.equal(prefsData.prefs.batterySaver, true);

    // 12. Audit log contains events
    const auditRes = await fetch(`${base}/api/relay/audit`, { headers: authHeaders });
    const auditData = await auditRes.json();
    assert.ok(auditData.audit.length >= 4);

    // 13. Spoken response shaping compresses long numbered desktop lists
    const shaped = relayModule.shapeForSpeech(
      "5.2 of 15.7 GiB available.\n1. Antigravity IDE · 2587 MiB\n2. Chrome · 1494 MiB\n3. svchost · 1752 MiB"
    );
    assert.ok(shaped.includes("Top items are"), `Expected shaped summary, got: ${shaped}`);
    assert.ok(shaped.includes("Full details are on your screen."), `Expected screen pointer, got: ${shaped}`);

    // 14. Task-completion callback watch triggers ONE incoming call when resolved
    const watchRes = await fetch(`${base}/api/relay/call/watch`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ taskId: "build_99", label: "App build & tests", priority: "critical" }),
    });
    assert.equal((await watchRes.json()).watch.status, "watching");

    const tasksRes = await fetch(`${base}/api/relay/tasks`, { headers: authHeaders });
    assert.equal((await tasksRes.json()).tasks.length, 1);

    const resolve1 = await fetch(`${base}/api/relay/call/resolve-watch`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ taskId: "build_99", status: "completed", summary: "All 30 tests passed." }),
    });
    const r1 = await resolve1.json();
    assert.equal(r1.initiated, true);
    assert.equal(r1.call.openingLine, "All 30 tests passed.");

    // Second resolve must NOT trigger a duplicate call
    const resolve2 = await fetch(`${base}/api/relay/call/resolve-watch`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ taskId: "build_99", status: "completed", summary: "Duplicate resolve." }),
    });
    assert.equal((await resolve2.json()).initiated, false);
    await fetch(`${base}/api/relay/call/end`, { method: "POST", headers: authHeaders, body: "{}" });

    // 15. In-call approval request & explicit response
    const apprRes = await fetch(`${base}/api/relay/approval`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ title: "Delete temp folder", detail: "12 files (42 MB)", actionKind: "file_delete" }),
    });
    const appr = (await apprRes.json()).approval;
    assert.equal(appr.status, "pending");

    const respRes = await fetch(`${base}/api/relay/approval/${appr.id}/respond`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ approved: true }),
    });
    assert.equal((await respRes.json()).approval.status, "approved");

    // 16. Smart presence gating suppresses 'important' when user is active on laptop
    await fetch(`${base}/api/relay/prefs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ suppressWhenActive: true, quietHoursEnabled: false }),
    });
    await fetch(`${base}/api/relay/presence`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ activeAt: Date.now() }),
    });
    const supImp = await fetch(`${base}/api/relay/call/trigger`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ priority: "important", reason: "Non-urgent note", dedupKey: "pres-1" }),
    });
    assert.equal((await supImp.json()).initiated, false);

    // Critical still bypasses presence gating
    const allowCrit = await fetch(`${base}/api/relay/call/trigger`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ priority: "critical", reason: "Critical failure", dedupKey: "pres-2" }),
    });
    assert.equal((await allowCrit.json()).initiated, true);

    // 17. Voice "denied" resolves a pending approval instantly at Tier 0
    const apprVRes = await fetch(`${base}/api/relay/approval`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ title: "Delete cache", detail: "10 MB", actionKind: "file_delete" }),
    });
    const apprV = (await apprVRes.json()).approval;
    const tDeny0 = Date.now();
    const denyTurn = await fetch(`${base}/api/relay/turn`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ text: "denied" }),
    });
    const denyLines = (await denyTurn.text()).trim().split("\n").map((l) => JSON.parse(l));
    const denyMs = Date.now() - tDeny0;
    assert.equal(denyLines[0].tier, 0, "Voice approval denial must hit Tier 0");
    assert.equal(denyLines[0].kind, "approval_denied");
    assert.equal(denyLines[0].approval.id, apprV.id);
    assert.ok(denyMs < 100, `Expected instant <100ms approval denial, got ${denyMs}ms`);

    // 18. Voice-triggered "call me when..." registers a real task watch
    const watchTurn = await fetch(`${base}/api/relay/turn`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ text: "watch my build and call me when it fails" }),
    });
    const watchLines = (await watchTurn.text()).trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(watchLines[0].tier, 0);
    assert.equal(watchLines[0].kind, "watch_created");
    assert.equal(watchLines[0].watch.priority, "critical");

    // 19. Non-repeating dry Jarvis greetings
    const g1Res = await fetch(`${base}/api/relay/call/end`, { method: "POST", headers: authHeaders, body: "{}" });
    assert.equal(g1Res.status, 200);
    const s1 = await (await fetch(`${base}/api/relay/call/start`, { method: "POST", headers: authHeaders, body: "{}" })).json();
    await fetch(`${base}/api/relay/call/end`, { method: "POST", headers: authHeaders, body: "{}" });
    const s2 = await (await fetch(`${base}/api/relay/call/start`, { method: "POST", headers: authHeaders, body: "{}" })).json();
    assert.ok(s1.call.openingLine && s2.call.openingLine, "Greetings must be non-empty");
    assert.notEqual(s1.call.openingLine, s2.call.openingLine, "Consecutive greetings must vary");
    await fetch(`${base}/api/relay/call/end`, { method: "POST", headers: authHeaders, body: "{}" });

    // 20. WS sinceSeq replay returns missed events
    const t2Res = await (await fetch(`${base}/api/relay/ticket`, { method: "POST", headers: authHeaders, body: "{}" })).json();
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}${t2Res.path}`);
    const ready2: any = await new Promise((resolve, reject) => {
      ws2.once("open", () => ws2.send(JSON.stringify({ ticket: t2Res.ticket, sinceSeq: 1 })));
      ws2.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "relay.ready") resolve(msg);
      });
      ws2.once("error", reject);
    });
    assert.ok(ready2.seq >= 1 && ready2.replayed >= 1, `Expected replayed missed events, got seq=${ready2.seq} replayed=${ready2.replayed}`);
    ws2.close();

    // 21. Safe app closing: relayService.cjs must never call Stop-Process / -Force
    const relaySrc = fs.readFileSync(path.join(__dirname, "../src/lib/os/relayService.cjs"), "utf8");
    assert.ok(!/Stop-Process\b/i.test(relaySrc), "closeDesktopApp must NEVER call Stop-Process or -Force");

    // 22. FCM token registration, refresh, status, fallback, and unregister
    const fcmReg1 = await (await fetch(`${base}/api/relay/fcm/register`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ token: "fcm-token-aaa-111" }),
    })).json();
    assert.equal(fcmReg1.success, true);
    assert.equal(fcmReg1.tokenCount, 1);
    assert.equal(fcmReg1.fcmConfigured, false);

    const fcmReg2 = await (await fetch(`${base}/api/relay/fcm/register`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ token: "fcm-token-bbb-222" }),
    })).json();
    assert.equal(fcmReg2.refreshed, true, "Updating token for same device should mark refreshed=true");
    assert.equal(fcmReg2.tokenCount, 1);

    const fcmStatus = await (await fetch(`${base}/api/relay/fcm/status`, { headers: authHeaders })).json();
    assert.equal(fcmStatus.tokenCount, 1);
    assert.equal(fcmStatus.devices[0].tokenTail, "-bbb-222");

    // Incoming trigger reports graceful FCM fallback when unconfigured
    const trigFcm = await (await fetch(`${base}/api/relay/call/trigger`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ priority: "critical", reason: "FCM fallback check", dedupKey: "fcm-fb-1" }),
    })).json();
    assert.equal(trigFcm.initiated, true);
    assert.equal(trigFcm.fcm.configured, false);
    assert.equal(trigFcm.fcm.sent, 0);
    await fetch(`${base}/api/relay/call/end`, { method: "POST", headers: authHeaders, body: "{}" });

    const fcmUnreg = await (await fetch(`${base}/api/relay/fcm/unregister`, {
      method: "POST",
      headers: authHeaders,
      body: "{}",
    })).json();
    assert.equal(fcmUnreg.removed, true);
    assert.equal(fcmUnreg.tokenCount, 0);

    ws.close();
    console.log("PASS: relayService.test.ts (22/22 assertions passed)");
  } finally {
    relay.closeAll();
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
