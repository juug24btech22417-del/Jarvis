import { NextResponse } from "next/server";
import { getAwareness } from "@/lib/orb/liveBrowser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const data = await getAwareness();
    return NextResponse.json({ ok: true, ...data });
  } catch (e) {
    return NextResponse.json({
      ok: false,
      attached: false,
      tab: null,
      tabs: [],
      selection: { text: "", source: "" },
      suggestions: [],
      error: e instanceof Error ? e.message : String(e),
    });
  }
}
