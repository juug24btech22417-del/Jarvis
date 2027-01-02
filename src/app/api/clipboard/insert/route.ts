import { NextRequest, NextResponse } from "next/server";
import { getWinHelper } from "@/lib/synapse/winHelper";
import { insertAtCursorInPage, insertIntoPage } from "@/lib/orb/liveBrowser";

// Put a copy-action result back where the user copied it from:
//   • tabUrl  → write straight into the page field / selection over CDP.
//   • hwnd    → focus that app window and press Ctrl+V (only when the copied
//               text is really selected in a typing field there).
//   • cursor  → phone / cross-device typing: insert at the caret of the focused
//               field on the page or in the focused desktop app.
//   • neither → leave the result on the clipboard and say so.
export const runtime = "nodejs";
export const maxDuration = 20;

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as {
    text?: string;
    hwnd?: number;
    tabUrl?: string;
    original?: string;
    cursor?: boolean;
  };
  const text = String(body.text || "");
  if (!text.trim()) return NextResponse.json({ ok: false, error: "Nothing to insert." }, { status: 400 });
  const helper = getWinHelper();

  // Phone / cross-device dictation: type at the current cursor (no original).
  if (body.cursor) {
    let cursorError = "";
    const inPage = await insertAtCursorInPage(text);
    if (inPage.ok) return NextResponse.json({ ok: true, method: inPage.method || "page-cursor" });
    const fg = await helper
      .request<{ ok?: boolean; hwnd?: number; title?: string; process?: string }>("foreground_window", {}, 3000)
      .catch(() => null);
    const fgHwnd = Number(fg?.hwnd) || 0;
    if (!fgHwnd || /electron|jarvis/i.test(String(fg?.process || ""))) {
      cursorError = "Focus the app or field where you want the text, then try again.";
    } else {
      const res = await helper
        .request<{ ok?: boolean; copied?: boolean; error?: string }>("paste_to_window", { hwnd: fgHwnd, text, cursor: true }, 6500)
        .catch(() => null);
      if (res?.ok) return NextResponse.json({ ok: true, method: "paste", title: String(fg?.title || "") });
      cursorError = res?.error || "The text could not be typed there. It is on your clipboard — press Ctrl+V.";
    }
    try {
      await helper.request("clipboard_set", { text }, 3000);
    } catch {
      /* clipboard optional */
    }
    return NextResponse.json({ ok: false, copied: true, error: cursorError });
  }

  let pageError = "";
  if (body.tabUrl) {
    const res = await insertIntoPage(text, body.tabUrl, body.original);
    if (res.ok) return NextResponse.json({ ok: true, method: res.method || "page" });
    pageError = res.error || "";
  }

  const hwnd = Number(body.hwnd) || 0;
  if (hwnd) {
    try {
      const res = await helper.request<{ ok?: boolean; copied?: boolean; error?: string }>(
        "paste_to_window",
        { hwnd, text, original: body.original || "" },
        6500
      );
      if (res?.ok) return NextResponse.json({ ok: true, method: "paste" });
      if (res?.error) pageError = res.error;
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
    error: pageError || "I could not find where this came from. The result is on your clipboard — press Ctrl+V.",
  });
}
