import { NextRequest, NextResponse } from "next/server";
import {
  createLiveSession,
  evaluateResourceBudget,
  getAllProfilerStats,
  getCortexHealth,
  getPerceptionStatus,
  getPrivacyState,
  getRoutingTraces,
  getSynapseWsInfo,
  getWorldModel,
  handleBargeIn,
  handlePartialTranscript,
  handoffToPhone,
  interruptAndSteer,
  listLearnedWorkflows,
  perceiveOnce,
  setCapturePaused,
  setMicPaused,
  startSynapseWsServer,
  triggerEmergencyStop,
  tryReflex,
  emergencyStopRequests,
  cancelRequest,
  cancelSessionRequests,
  getRequestIsolationStats,
} from "@/lib/synapse";

export async function GET(req: NextRequest) {
  const mode = req.nextUrl.searchParams.get("mode") || "status";
  if (mode === "voice_privacy") return NextResponse.json({paused:getPrivacyState().micPaused});
  if (mode === "traces") {
    return NextResponse.json({ ok: true, traces: getRoutingTraces() });
  }
  if (mode === "ws_ensure") {
    const ws = startSynapseWsServer();
    return NextResponse.json({ ok: true, ws,token:createLiveSession("orb_desktop").token });
  }
  if (mode === "perceive") {
    const sample = await perceiveOnce({ force: true, withUia: true });
    return NextResponse.json({
      ok: true,
      changed: sample.changed,
      diffScore: sample.diffScore,
      elementsCount: sample.elements?.length ?? 0,
      world: getWorldModel().snapshot(),
    });
  }
  const ws = startSynapseWsServer();
  return NextResponse.json({
    ok: true,
    ws,
    perception: getPerceptionStatus(),
    governor: evaluateResourceBudget(),
    privacy: getPrivacyState(),
    cortex: getCortexHealth(),
    requests: getRequestIsolationStats(),
    profiler: getAllProfilerStats(),
    workflows: await listLearnedWorkflows(),
    world: getWorldModel().summarizeForPrompt(),
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      action?: string;
      sessionId?: string;
      text?: string;
      paused?: boolean;epoch?:string;
      requestId?: string;
      reason?: string;
      includeParallel?: boolean;
    };
    if (body.action === "emergency_stop") {
      // Stops all request scopes and task tokens across sessions, even when
      // no paid model call is in flight.
      const stopped = emergencyStopRequests(body.reason || "Emergency stop triggered.");
      return NextResponse.json({ ok: true, stopped });
    }
    if (body.action === "cancel_request" || body.action === "cancel") {
      const requestId = typeof body.requestId === "string" ? body.requestId : "";
      if (!requestId) return NextResponse.json({ ok: false, error: "requestId is required" }, { status: 400 });
      const cancelled = cancelRequest(requestId, body.reason || "Cancelled by user.");
      return NextResponse.json({ ok: true, cancelled, requestId });
    }
    if (body.action === "cancel_session") {
      if (!body.sessionId) return NextResponse.json({ ok: false, error: "sessionId is required" }, { status: 400 });
      const stopped = cancelSessionRequests(body.sessionId, body.reason || "Cancelled by user.", body.includeParallel === true);
      return NextResponse.json({ ok: true, stopped });
    }
    if (body.action === "session_start") {
      const ws = startSynapseWsServer();
      const session = createLiveSession(body.sessionId);
      return NextResponse.json({ ok: true, sessionId: session.sessionId, token: session.token, ws: getSynapseWsInfo() ?? ws });
    }
    if (body.action === "interrupt" && body.sessionId && body.text) {
      const res = interruptAndSteer(body.sessionId, body.text);
      return NextResponse.json({ ok: true, ...res });
    }
    if (body.action === "reflex" && body.text) {
      const res = await tryReflex(body.text);
      return NextResponse.json({ ok: true, ...res });
    }
    if (body.action === "privacy") {
      if (typeof body.paused === "boolean") setCapturePaused(body.paused);
      return NextResponse.json({ ok: true, privacy: getPrivacyState() });
    }
    if (body.action === "mic_privacy") {
      if (typeof body.paused === "boolean") setMicPaused(body.paused);
      return NextResponse.json({ ok: true, privacy: getPrivacyState() });
    }
    if (body.action === "handoff") {
      const res = await handoffToPhone(body.text);
      return NextResponse.json(res);
    }
    if (body.action === "partial_transcript" && body.text) {
      const res = await handlePartialTranscript(body.sessionId || "orb_desktop", body.text);
      return NextResponse.json({ ok: true, ...res });
    }
    if (body.action === "barge_in" && body.text) {
      const res = handleBargeIn(body.sessionId || "orb_desktop", body.text);
      return NextResponse.json({ ok: true, ...res });
    }
    return NextResponse.json({ ok: false, error: "Invalid action" }, { status: 400 });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || "Synapse error" }, { status: 500 });
  }
}
