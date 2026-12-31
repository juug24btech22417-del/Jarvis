import { NextRequest, NextResponse } from "next/server";
import { askAcrossTabs, getAwareness } from "@/lib/orb/liveBrowser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** List open tabs. */
export async function GET() {
  try {
    const data = await getAwareness();
    return NextResponse.json({ ok: true, attached: data.attached, tabs: data.tabs });
  } catch (e) {
    return NextResponse.json({ ok: false, tabs: [], error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

/** Ask a question across all open tabs. */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { question?: string };
    const question = String(body.question || "").trim();
    if (!question) return NextResponse.json({ ok: false, error: "question required" }, { status: 400 });
    return NextResponse.json(await askAcrossTabs(question));
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
