import { NextRequest, NextResponse } from 'next/server';

const WHATSAPP_SERVER = process.env.WHATSAPP_SERVER_URL || 'http://localhost:3100';

// GET /api/whatsapp/status - Check WhatsApp connection status
export async function GET(req: NextRequest) {
  try {
    const res = await fetch(`${WHATSAPP_SERVER}/status${req.nextUrl.searchParams.has("probe") ? "?probe=1" : ""}`, { signal: AbortSignal.timeout(5000) });
    const data = await res.json();
    return NextResponse.json(data);
  } catch (error) {
    console.error('[WhatsApp Status] Error:', error);
    return NextResponse.json(
      {
        success: false,
        error: 'WhatsApp server not running. Please start it with: node whatsapp-server.js',
      },
      { status: 500 }
    );
  }
}
