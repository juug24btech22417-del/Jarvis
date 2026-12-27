// TypeScript bridge for JARVIS Portal.

export interface PortalStatus {
  success: boolean;
  scrcpy: { available: boolean; version: string | null };
  running: boolean;
  session: Record<string, unknown> | null;
  devices: Array<{
    serial: string;
    state: string;
    model: string;
    product: string;
    transport: "usb" | "wifi" | "tailscale";
  }>;
  activeDevice: {
    serial: string;
    battery: { level: number | null; charging: boolean; source: string } | null;
    resolution: string | null;
    ip: string | null;
    awake: boolean;
    locked: boolean;
  } | null;
}

function brokerUrl(path: string): string {
  const port = Number(process.env.JARVIS_REMOTE_PORT) || 3311;
  return `http://127.0.0.1:${port}${path}`;
}

export async function getPortalStatus(): Promise<PortalStatus | null> {
  try {
    const r = await fetch(brokerUrl("/api/portal/status"), { cache: "no-store", signal: AbortSignal.timeout(5000) });
    return r.ok ? ((await r.json()) as PortalStatus) : null;
  } catch {
    return null;
  }
}

export async function startPortal(opts: Record<string, unknown> = {}) {
  const r = await fetch(brokerUrl("/api/portal/start"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(opts),
    signal: AbortSignal.timeout(8000),
  });
  return r.json();
}

export async function stopPortal() {
  const r = await fetch(brokerUrl("/api/portal/stop"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(5000),
  });
  return r.json();
}

export async function portalAction(action: string, extra: Record<string, unknown> = {}) {
  const r = await fetch(brokerUrl("/api/portal/action"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...extra }),
    signal: AbortSignal.timeout(8000),
  });
  return r.json();
}
