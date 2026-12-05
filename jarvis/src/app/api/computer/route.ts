import { NextRequest, NextResponse } from "next/server";
import { detectComputerTask, runComputerTask, type ComputerMode } from "@/lib/computer";
import { currentWalkthrough, handleRingCommand } from "@/lib/computer/rings";

export const maxDuration = 120;

/**
 * POST /api/computer
 *
 * Body: { text }                  → detect what the user meant and do it
 *       { mode, goal, app?, ... } → run a specific mode directly (used by tests)
 *
 * GET  /api/computer?text=…       → classify only, changes nothing
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const text = typeof body?.text === "string" ? body.text : "";
  const forcedMode = typeof body?.mode === "string" ? (body.mode as ComputerMode) : null;

  if (!forcedMode && !text.trim()) {
    return NextResponse.json({ ok: false, error: "text is required" }, { status: 400 });
  }

  if (!forcedMode) {
    // "click 2" / "next" refers to the walkthrough already on screen.
    const ring = await handleRingCommand(text);
    if (ring) {
      return NextResponse.json({
        ok: true,
        mode: "guide",
        task: { mode: "guide", goal: text },
        reply: ring.reply,
        detail: { ring: { index: ring.index, total: ring.total } },
      });
    }
  }

  const task = forcedMode
    ? {
        mode: forcedMode,
        goal: typeof body?.goal === "string" && body.goal.trim() ? body.goal.trim() : text,
        app: typeof body?.app === "string" ? body.app : undefined,
        language: typeof body?.language === "string" ? body.language : undefined,
        path: typeof body?.path === "string" ? body.path : undefined,
      }
    : await detectComputerTask(text);

  if (task.mode === "none") {
    return NextResponse.json({ ok: true, mode: "none", reply: "" });
  }

  try {
    const outcome = await runComputerTask(task);
    if (outcome.mode === "none") {
      return NextResponse.json({ ok: true, mode: "none", reply: "" });
    }
    return NextResponse.json({
      ok: outcome.result.ok,
      mode: outcome.mode,
      task,
      reply: outcome.result.reply,
      detail: outcome.result,
    });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, mode: task.mode, error: err?.message || String(err) },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  // ?rings=1 — the live walkthrough (numbers, rectangles, which one is up).
  // Used by the auto-advance test and handy when debugging a ring by hand.
  if (req.nextUrl.searchParams.get("rings") === "1") {
    return NextResponse.json({ ok: true, rings: currentWalkthrough() });
  }
  const text = req.nextUrl.searchParams.get("text") ?? "";
  const task = await detectComputerTask(text);
  return NextResponse.json({ ok: true, task });
}
