"use client";

import { useCallback, useEffect, useState } from "react";

interface PortalStatus {
  success: boolean;
  scrcpy: { available: boolean; version: string | null };
  running: boolean;
  session: { serial?: string; audio?: boolean; maxFps?: number; maxSize?: number } | null;
  devices: Array<{
    serial: string;
    state: string;
    model: string;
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

const QUICK_APPS = ["WhatsApp", "YouTube", "Spotify", "Chrome", "Camera", "Notes", "Settings", "Jarvis"];

export default function PortalPage() {
  const [status, setStatus] = useState<PortalStatus | null>(null);
  const [message, setMessage] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const [audio, setAudio] = useState<boolean>(true);
  const [landscape, setLandscape] = useState<boolean>(false);
  const [maxSize, setMaxSize] = useState<number>(1280);
  const [wirelessAddr, setWirelessAddr] = useState<string>("");
  const [textInput, setTextInput] = useState<string>("");
  const [shotTick, setShotTick] = useState<number>(0);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/portal/status", { cache: "no-store" });
      if (r.ok) setStatus(await r.json());
    } catch {
      setMessage("Portal broker unreachable on port 3311.");
    }
  }, []);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 4000);
    return () => clearInterval(id);
  }, [refresh]);

  const callOp = async (op: string, body?: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await fetch(`/api/portal/${op}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body || {}),
      });
      const d = await r.json();
      setMessage(d.error || (d.fileName ? `Saved ${d.fileName}` : d.rotation ? `Rotated: ${d.rotation}` : d.success ? "Done" : "Failed"));
      await refresh();
      if (op === "action" && body?.action === "screenshot") setShotTick(Date.now());
    } catch {
      setMessage("Request failed. Check broker status.");
    } finally {
      setBusy(false);
    }
  };

  const dev = status?.devices?.find((d) => d.state === "device");
  const info = status?.activeDevice;

  return (
    <main className="min-h-screen bg-[#0b0b0c] text-[#f7f7f6] px-6 py-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-5">
          <div>
            <p className="text-[11px] uppercase tracking-[0.26em] text-[#a6a6ae]">J.A.R.V.I.S.</p>
            <h1 className="text-3xl font-medium tracking-tight">Portal</h1>
          </div>
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3.5 py-1.5 text-xs">
              <i className={`h-2 w-2 rounded-full ${dev ? "bg-[#b4f3d3]" : "bg-[#ffb5aa]"}`} />
              {dev ? `${dev.model} · ${dev.transport.toUpperCase()}` : "No phone connected"}
            </span>
            {status?.scrcpy?.available && (
              <span className="rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-[#a6a6ae]">
                scrcpy {status.scrcpy.version}
              </span>
            )}
          </div>
        </header>

        <div className="grid gap-6 md:grid-cols-[320px_1fr]">
          {/* Phone preview frame */}
          <section className="flex flex-col items-center rounded-3xl border border-white/10 bg-[#141416] p-4">
            <div className="relative aspect-[9/19.5] w-full max-w-[270px] overflow-hidden rounded-[2rem] border border-white/15 bg-black shadow-2xl">
              {dev ? (
                // Live snapshot preview of the connected phone (interactive 60fps window runs via scrcpy)
                <img
                  src={`/api/portal/screenshot?t=${shotTick}`}
                  alt="Phone screen preview"
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="grid h-full place-items-center p-6 text-center text-sm text-[#a6a6ae]">
                  Connect your Samsung S24 Ultra via USB or Wireless ADB to open Portal.
                </div>
              )}
              {info?.locked && (
                <div className="absolute inset-x-3 bottom-3 rounded-full bg-black/80 px-3 py-1 text-center text-[11px] text-[#ffb5aa]">
                  Phone is locked
                </div>
              )}
            </div>
            <div className="mt-4 flex w-full justify-between text-xs text-[#a6a6ae]">
              <span>{info?.battery?.level != null ? `${info.battery.level}%${info.battery.charging ? " ⚡" : ""}` : "Battery —"}</span>
              <span>{info?.resolution || "—"}</span>
              <button onClick={() => setShotTick(Date.now())} className="text-white/80 hover:text-white">Refresh</button>
            </div>
          </section>

          {/* Controls */}
          <section className="space-y-5">
            <div className="rounded-3xl border border-white/10 bg-[#141416] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-medium uppercase tracking-widest text-[#a6a6ae]">Live Mirroring Window</h2>
                  <p className="text-xs text-[#a6a6ae] mt-1">
                    {status?.running ? "Interactive scrcpy 60 FPS window is active." : "Opens a floating always-on-top phone window with mouse, keyboard & audio."}
                  </p>
                </div>
                <div className="flex gap-2">
                  {!status?.running ? (
                    <button
                      disabled={busy || !dev}
                      onClick={() => callOp("start", { audio, landscape, maxSize, borderless: false, alwaysOnTop: true })}
                      className="rounded-full bg-white px-5 py-2 text-sm font-semibold text-black disabled:opacity-40"
                    >
                      Open Portal
                    </button>
                  ) : (
                    <>
                      <button
                        disabled={busy}
                        onClick={() => callOp("reconnect", { audio, landscape, maxSize })}
                        className="rounded-full border border-white/15 bg-white/5 px-4 py-2 text-sm"
                      >
                        Reconnect
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => callOp("stop")}
                        className="rounded-full bg-[#e24b4b] px-4 py-2 text-sm font-semibold text-white"
                      >
                        Close
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap gap-3 text-xs">
                <label className="flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5">
                  <input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} />
                  Audio forwarding
                </label>
                <label className="flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5">
                  <input type="checkbox" checked={landscape} onChange={(e) => setLandscape(e.target.checked)} />
                  Landscape
                </label>
                <select
                  value={maxSize}
                  onChange={(e) => setMaxSize(Number(e.target.value))}
                  className="rounded-full border border-white/10 bg-[#1b1b1e] px-3 py-1.5 text-white"
                >
                  <option value={960}>960p (Low CPU)</option>
                  <option value={1280}>1280p (Balanced)</option>
                  <option value={1920}>1920p (Sharp)</option>
                </select>
              </div>
            </div>

            <div className="rounded-3xl border border-white/10 bg-[#141416] p-5 space-y-3">
              <h2 className="text-xs font-medium uppercase tracking-widest text-[#a6a6ae]">Navigation & Input</h2>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 text-xs">
                {["back", "home", "recents", "rotate", "wakeup", "screenshot"].map((act) => (
                  <button
                    key={act}
                    disabled={busy || !dev}
                    onClick={() => callOp("action", { action: act })}
                    className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2.5 capitalize hover:bg-white/10 disabled:opacity-40"
                  >
                    {act}
                  </button>
                ))}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!textInput.trim()) return;
                  callOp("action", { action: "text", text: textInput.trim() });
                  setTextInput("");
                }}
                className="flex gap-2 pt-2"
              >
                <input
                  value={textInput}
                  onChange={(e) => setTextInput(e.target.value)}
                  placeholder="Type text on phone…"
                  className="flex-1 rounded-full border border-white/10 bg-black/40 px-4 py-2 text-sm outline-none focus:border-white/40"
                />
                <button disabled={busy || !dev} className="rounded-full bg-white px-4 py-2 text-sm font-medium text-black disabled:opacity-40">
                  Send
                </button>
              </form>
            </div>

            <div className="rounded-3xl border border-white/10 bg-[#141416] p-5 space-y-3">
              <h2 className="text-xs font-medium uppercase tracking-widest text-[#a6a6ae]">Quick Launch Android Apps</h2>
              <div className="flex flex-wrap gap-2">
                {QUICK_APPS.map((app) => (
                  <button
                    key={app}
                    disabled={busy || !dev}
                    onClick={() => callOp("action", { action: "open_app", app: app.toLowerCase() })}
                    className="rounded-full border border-white/10 bg-white/5 px-3.5 py-1.5 text-xs hover:bg-white/10 disabled:opacity-40"
                  >
                    {app}
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-3xl border border-white/10 bg-[#141416] p-5 space-y-3">
              <h2 className="text-xs font-medium uppercase tracking-widest text-[#a6a6ae]">Wireless ADB (Wi-Fi / Tailscale)</h2>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!wirelessAddr.trim()) return;
                  callOp("wireless", { address: wirelessAddr.trim() });
                }}
                className="flex gap-2"
              >
                <input
                  value={wirelessAddr}
                  onChange={(e) => setWirelessAddr(e.target.value)}
                  placeholder={info?.ip ? `${info.ip}:5555` : "192.168.31.252:5555"}
                  className="flex-1 rounded-full border border-white/10 bg-black/40 px-4 py-2 text-sm outline-none focus:border-white/40"
                />
                <button disabled={busy} className="rounded-full border border-white/15 bg-white/10 px-4 py-2 text-sm hover:bg-white/20">
                  Connect
                </button>
              </form>
              {message && <p className="text-xs text-[#b4f3d3]">{message}</p>}
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
