import { NextResponse } from "next/server";
import os from "os";
import { startContinuityShortcut } from "@/lib/os/continuityShortcut";
export const dynamic = "force-dynamic";

// Phone-remote status — starts the LAN broker on demand and returns the
// URL that gets encoded into the QR code shown in PhoneRemotePanel.

type BrokerModule = {
  startBroker: () => Promise<{ port: number; ip: string } | null>;
  listDevices: () => { id: string; scope: string; address: string; pairedAt: string }[];
  revokeDevice: (id: string) => boolean;
  pairingUrl: () => string;
  teleportUrl: (port: number, id: string | null, scanner: boolean) => string;
};

// Cache across invocations in dev (module scope survives route reloads
// within the same server process).
const g = globalThis as unknown as { __jarvisRemoteBroker?: BrokerModule | null };

export async function GET(req: Request) {
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.get("host") || "") ||
      req.headers.get("sec-fetch-site") === "cross-site") {
    return NextResponse.json({ error: "Open the Phone Remote panel on the desktop" }, { status: 403 });
  }
  let broker = g.__jarvisRemoteBroker;
  if (broker === undefined) {
    try {
      // Runtime require on purpose: native .cjs, must not be bundled. (The
      // @typescript-eslint disable comment that used to sit here referenced
      // an uninstalled plugin and broke `next build`.)
      const mod = require("@/lib/os/remoteBroker.cjs") as BrokerModule;
      broker = mod;
      g.__jarvisRemoteBroker = broker;
    } catch (err) {
      return NextResponse.json(
        { success: false, error: "Broker unavailable", details: String(err) },
        { status: 503 }
      );
    }
  }

  if (!broker || !(await broker.startBroker())) {
    return NextResponse.json(
      { success: false, error: "Broker unavailable" },
      { status: 503 }
    );
  }

  startContinuityShortcut();
  const query = new URL(req.url).searchParams;
  if (query.has("devices")) return NextResponse.json({ devices: broker.listDevices() }, { headers: { "Cache-Control": "no-store" } });
  const port = Number(new URL(req.url).port) || 3000;
  return NextResponse.json({
    success: true,
    url: query.get("surface") === "teleport"
      ? broker.teleportUrl(port, query.get("id"), query.get("tab") === "scanner")
      : broker.pairingUrl(),
    host: os.hostname(),
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(req: Request) {
  const id = new URL(req.url).searchParams.get("id") || "";
  const revoked = g.__jarvisRemoteBroker?.revokeDevice(id) || false;
  return NextResponse.json({ revoked }, { status: revoked ? 200 : 404 });
}
