// Undo the last tape action (or a range / a specific entry).
//
// POST /api/action-tape/undo
//   body: { text?: string, entryId?: string, count?: number, sinceMinutes?: number, confirm?: boolean }
//   - `text` is parsed with parseUndoRequest ("undo the last 3 actions").
//   - Without `confirm`, a plan that touches more than one action or skips
//     something returns status "needs_confirm" and changes nothing.
//
// Response: { ok, status, message, plan: { steps, skipped }, results }

import { NextRequest, NextResponse } from "next/server";
import { executeUndoRequest } from "@/lib/actiontape/run";
import { parseUndoRequest, type UndoRequest } from "@/lib/actiontape/tape";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }

  let request: UndoRequest | null = null;
  if (typeof body.text === "string" && body.text.trim()) {
    request = parseUndoRequest(body.text);
    if (!request) {
      return NextResponse.json({ ok: false, error: "That is not an undo request." }, { status: 400 });
    }
  } else {
    request = { onlyLatest: true };
    if (typeof body.entryId === "string" && body.entryId) {
      request.entryId = body.entryId;
    } else {
      const count = Number(body.count);
      if (Number.isFinite(count) && count > 0) {
        request.count = Math.min(50, Math.floor(count));
        request.onlyLatest = false;
      }
      const sinceMinutes = Number(body.sinceMinutes);
      if (Number.isFinite(sinceMinutes) && sinceMinutes > 0) {
        request.sinceMinutes = Math.min(7 * 1440, Math.floor(sinceMinutes));
        request.onlyLatest = false;
      }
    }
  }

  try {
    const outcome = await executeUndoRequest(request, {
      confirm: body.confirm === true && Array.isArray(body.expected),
      expected: Array.isArray(body.expected)?body.expected:undefined,
      source: "orb",
    });
    return NextResponse.json(outcome, { status: 200 });
  } catch (e) {
    return NextResponse.json(
      { ok: false, status: "failed", error: (e as Error).message || "Undo failed." },
      { status: 500 }
    );
  }
}
