import { NextRequest, NextResponse } from "next/server";
import { runSelectionAction, type SelectionAction } from "@/lib/orb/liveBrowser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      action?: SelectionAction;
      text?: string;
      context?: { title?: string; url?: string };
    };
    const result = await runSelectionAction(
      body.action as SelectionAction,
      String(body.text || ""),
      body.context
    );
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
