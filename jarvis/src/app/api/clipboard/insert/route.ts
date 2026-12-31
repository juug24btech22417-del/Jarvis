import { NextRequest, NextResponse } from "next/server";
import { getWinHelper } from "@/lib/synapse/winHelper";
import { insertIntoPage } from "@/lib/orb/liveBrowser";

// Put a copy-action result back where the user copied it from:
//   • tabUrl  → write straight into the page field / selection over CDP.
//   • hwnd    → focus that app window and press Ctrl+V.
//   • neither → leave the result on the clipboard and say so.
export const runtime = "nodejs";
export const maxDuration = 20;

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as {
    text?: string;
    hwnd?: number;
    tabUrl?: string;
    original?: string;
  };
  const text = String(body.text || "");
  if (!text.trim()) return NextResponse.json({ ok: false, error: "Nothing to insert." }, { status: 400 });
  const helper = getWinHelper();

  if (body.tabUrl) {
    const res = await insertIntoPage(text, body.tabUrl, body.original);
    if (res.ok) return NextResponse.json({ ok: true, method: res.method || "page" });
    try {
      await helper.request("clipboard_set", { text }, 3000);
    } catch {
      /* clipboard optional */
    }
    return NextResponse.json({
      ok: false,
      copied: true,
      error: res.error || "There is no editable place here. The result is on your clipboard — press Ctrl+V.",
    });
  }

  const hwnd = Number(body.hwnd) || 0;
  if (hwnd) {
    try {
      const res = await helper.request<{ ok?: boolean; copied?: boolean; error?: string }>(
        "paste_to_window",
        { hwnd, text },
        6500
      );
      if (res?.ok) return NextResponse.json({ ok: true });
      return NextResponse.json({
        ok: false,
        copied: res?.copied !== false,
        error: res?.error || "The result is on your clipboard — press Ctrl+V.",
      });
    } catch {
      /* fall through to clipboard */
    }
  }

  try {
    await helper.request("clipboard_set", { text }, 3000);
  } catch {
    /* clipboard optional */
  }
  return NextResponse.json({
    ok: false,
    copied: true,
    error: "I could not find where this came from. The result is on your clipboard — press Ctrl+V.",
  });
}
