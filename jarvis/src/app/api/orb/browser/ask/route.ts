import { NextRequest, NextResponse } from "next/server";
import { askAboutPage, askAcrossTabs, looksLikeCrossTabQuestion, type PageTurn } from "@/lib/orb/liveBrowser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      question?: string;
      history?: PageTurn[];
      scope?: "page" | "tabs" | "auto";
      tabUrl?: string;
    };
    const question = String(body.question || "").trim();
    if (!question) return NextResponse.json({ ok: false, error: "question required" }, { status: 400 });
    const scope = body.scope || "auto";
    const useTabs = scope === "tabs" || (scope === "auto" && looksLikeCrossTabQuestion(question));
    if (useTabs) {
      const result = await askAcrossTabs(question);
      return NextResponse.json({ ...result, scope: "tabs" });
    }
    const history = Array.isArray(body.history) ? body.history.slice(-6) : [];
    const result = await askAboutPage(question, history, body.tabUrl);
    return NextResponse.json({ ...result, scope: "page" });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
