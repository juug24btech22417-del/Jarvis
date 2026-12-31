import { NextResponse } from "next/server";
import { getWinHelper } from "@/lib/synapse/winHelper";

// Which app was in front when the user copied? Used to paste a result back
// into the same place ("Insert back"). The orb's own Electron shell is never
// a target.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const res = await getWinHelper().request<{ ok?: boolean; hwnd?: number; title?: string; process?: string }>(
      "foreground_window",
      {},
      3000
    );
    const hwnd = Number(res?.hwnd) || 0;
    const proc = String(res?.process || "");
    const self = !hwnd || /electron|jarvis/i.test(proc);
    return NextResponse.json({
      ok: !!hwnd,
      hwnd: self ? 0 : hwnd,
      title: self ? "" : String(res?.title || ""),
      process: self ? "" : proc,
    });
  } catch (e) {
    return NextResponse.json({ ok: false, hwnd: 0, error: e instanceof Error ? e.message : "No foreground window" });
  }
}
