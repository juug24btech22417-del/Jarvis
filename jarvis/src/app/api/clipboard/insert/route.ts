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
    backspaces?: number;
  };
  const text = String(body.text || "");
  const backspaces = body.cursor ? Math.max(0, Math.min(400, Math.floor(Number(body.backspaces) || 0))) : 0;
  if (!text.trim() && !backspaces) return NextResponse.json({ ok: false, error: "Nothing to insert." }, { status: 400 });
  const helper = getWinHelper();

  // Phone / cross-device dictation: type at the current cursor (no original).
  if (body.cursor) {
    let cursorError = "";
    const fg = await helper
      .request<{ ok?: boolean; hwnd?: number; title?: string; process?: string }>("foreground_window", {}, 3000)
      .catch(() => null);
    const fgProc = String(fg?.process || "");
    const fgTitle = String(fg?.title || "");
    const fgHwnd = Number(fg?.hwnd) || 0;
    // Use the debug-browser DOM path only when that same browser window is in
    // front. Another app (or a non-debug browser) must use OS-level typing.
    if (/^(?:chrome|msedge|brave|opera|vivaldi|chromium|arc|firefox)$/i.test(fgProc)) {
      const inPage = await insertAtCursorInPage(text, fgTitle, backspaces);
      if (inPage.ok) return NextResponse.json({ ok: true, method: inPage.method || "page-cursor" });
    }
    if (!fgHwnd) {
      cursorError = "Focus the app or field where you want the text, then try again.";
    } else {
      const res = await helper
        .request<{ ok?: boolean; copied?: boolean; error?: string; method?: string }>(
          "paste_to_window",
          { hwnd: fgHwnd, text, cursor: true, backspaces },
          8000
        )
        .catch(() => null);
      if (res?.ok) return NextResponse.json({ ok: true, method: res.method || "typed", title: fgTitle });
      cursorError = res?.error || "The text could not be typed there. Focus a text field on the laptop and try again.";
    }
    // Never write dictation to the clipboard. The Orb watches the clipboard
    // for copies, so a fallback copy would pop its "Copied" action dock
    // instead of typing the text at the cursor.
    return NextResponse.json({ ok: false, copied: false, error: cursorError });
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
