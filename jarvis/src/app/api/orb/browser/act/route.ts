import { NextRequest, NextResponse } from "next/server";
import { browserAct } from "@/lib/orb/liveBrowser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      instruction?: string;
      stage?: "plan" | "run" | "cancel";
      token?: string;
      approved?: boolean;
      tabUrl?: string;
    };
    const result = await browserAct(String(body.instruction || ""), {
      stage: body.stage || "plan",
      token: body.token,
      approved: !!body.approved,
      tabUrl: body.tabUrl,
    });
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
