// Optional webhook transport — only enabled when
// TELEGRAM_USE_WEBHOOK=true. Returns 200 either way so a curl test
// doesn't 404; the long-polling path in `poller.ts` continues to be
// the default.

import { NextRequest, NextResponse } from "next/server";

export async function POST(req: NextRequest) {
  if (process.env.TELEGRAM_USE_WEBHOOK !== "true") {
    return NextResponse.json(
      { ok: false, mode: "long-polling", message: "Webhook disabled" },
      { status: 200 }
    );
  }
  return NextResponse.json(
    { ok: false, mode: "unsupported", message: "Webhook delivery is unavailable. Remove the Telegram webhook and use the JARVIS poller." },
    { status: 501 }
  );
}
