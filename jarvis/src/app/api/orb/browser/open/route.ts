import { NextRequest, NextResponse } from "next/server";
import { openUrls } from "@/lib/orb/liveBrowser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Open copied links as new tabs in the debuggable browser. */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { urls?: unknown };
    const urls = Array.isArray(body.urls) ? body.urls.map(String) : [];
    return NextResponse.json(await openUrls(urls));
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}
