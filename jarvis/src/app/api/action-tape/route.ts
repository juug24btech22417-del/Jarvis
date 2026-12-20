// Action tape API — recent actions and the newest undoable one.
//
// GET /api/action-tape?limit=20
//   → { ok, latest: TapeItem | null, entries: TapeItem[] }

import { NextRequest, NextResponse } from "next/server";
import { listEntries } from "@/lib/actiontape/store";
import { findLatestReversible, type TapeEntry } from "@/lib/actiontape/tape";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function toItem(e: TapeEntry) {
  return {
    id: e.id,
    kind: e.kind,
    label: e.label,
    target: e.target,
    status: e.status,
    source: e.source,
    at: e.at,
    undoneAt: e.undoneAt,
    reversible: !!e.undo,
  };
}

export async function GET(req: NextRequest) {
  const raw = Number(req.nextUrl.searchParams.get("limit") ?? 20);
  const limit = Number.isFinite(raw) ? Math.max(1, Math.min(50, Math.floor(raw))) : 20;
  const entries = await listEntries(500);
  const latest = findLatestReversible(entries);
  return NextResponse.json({
    ok: true,
    latest: latest ? toItem(latest) : null,
    entries: entries.slice(0, limit).map(toItem),
  });
}
