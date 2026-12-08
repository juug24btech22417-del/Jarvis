"use client";

import { useEffect, useRef } from "react";
import { useAudioReactivity } from "@/hooks/useAudioReactivity";
import type { ArtworkPalette } from "@/lib/media/palette";

/**
 * Mirrored bar equalizer driven by the machine's real audio.
 *
 * The WASAPI loopback meter delivers timestamped 0..1 peaks at ~40Hz. Bar i
 * shows the peak at a specific moment in that timeline, newest on the right,
 * so a beat lights up when it is heard instead of after a buffer. A local
 * playhead advances with dt (smooth at 60/144Hz) and is nudged onto the newest
 * sample each frame, so the scroll stays silky without drifting from the song.
 *
 * No FFT exists anywhere in this stack (the audio is a peak meter, not a
 * stream), so the bars show the real envelope rather than invented bands.
 */

const WINDOW_MS = 620;

export default function MediaWaveform({
  palette,
  height = 36,
  className = "",
}: {
  palette: ArtworkPalette;
  height?: number;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useAudioReactivity();
  const paletteRef = useRef(palette);
  paletteRef.current = palette;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    let last = performance.now();
    let playhead = 0;
    let gain = 1;
    let w = 0;
    let h = 0;
    let bars: { value: number }[] = [];

    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reduced = mq.matches;
    const onMq = () => {
      reduced = mq.matches;
    };
    mq.addEventListener?.("change", onMq);

    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.max(20, Math.min(64, Math.round(w / 9)));
      if (bars.length !== count) bars = Array.from({ length: count }, () => ({ value: 0 }));
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    /** Interpolated peak at a meter timestamp. */
    const sampleAt = (t: number, env: number[], ts: number[]) => {
      if (!env.length) return 0;
      if (t <= ts[0]) return env[0];
      if (t >= ts[ts.length - 1]) return env[env.length - 1];
      let lo = 0;
      let hi = ts.length - 1;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (ts[mid] <= t) lo = mid;
        else hi = mid;
      }
      const span = ts[hi] - ts[lo] || 1;
      const f = (t - ts[lo]) / span;
      return env[lo] + (env[hi] - env[lo]) * f;
    };

    const draw = (now: number, dt: number) => {
      const audio = audioRef.current;
      const env = audio.envelope;
      const ts = audio.envelopeT;
      const newest = ts.length ? ts[ts.length - 1] : 0;

      // Smooth local clock: advance by real time, then converge on the meter.
      if (!playhead) playhead = newest;
      playhead += dt * 1000;
      const lag = newest - playhead;
      if (lag > 40) playhead += lag * Math.min(1, dt * 12);
      else if (lag < -90) playhead = newest;

      // Auto-gain on the 80th percentile, not the loudest hit.
      let peak = 0;
      if (env.length >= 4) {
        const sorted = [...env].sort((a, b) => a - b);
        peak = sorted[Math.floor(sorted.length * 0.8)];
      } else {
        for (let i = 0; i < env.length; i++) if (env[i] > peak) peak = env[i];
      }
      const targetGain = Math.min(8, 1 / Math.max(0.05, peak * 0.8));
      gain += (targetGain - gain) * (1 - Math.exp(-dt * 1.6));

      const p = paletteRef.current;
      const mid = h / 2;
      const maxH = h * 0.42;
      const active = audio.musicPlaying && !reduced;
      const idleAmount = active ? 0 : 1;

      const n = bars.length;
      const step = WINDOW_MS / Math.max(1, n - 1);

      ctx.clearRect(0, 0, w, h);

      // Ambient wash.
      const wash = ctx.createRadialGradient(w / 2, mid, 0, w / 2, mid, Math.max(w, h) / 1.35);
      wash.addColorStop(0, p.tintStrong);
      wash.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = wash;
      ctx.fillRect(0, 0, w, h);

      const gap = Math.max(1.5, (w / n) * 0.38);
      const barW = Math.max(1.5, w / n - gap);
      const radius = barW / 2;

      const fill = ctx.createLinearGradient(0, 0, w, 0);
      fill.addColorStop(0, p.secondary);
      fill.addColorStop(0.55, p.accent);
      fill.addColorStop(1, p.primary);
      ctx.fillStyle = fill;
      ctx.shadowColor = p.glow;
      ctx.shadowBlur = 12;

      for (let i = 0; i < n; i++) {
        const t = playhead - (n - 1 - i) * step;
        const raw = Math.min(1.25, sampleAt(t, env, ts) * gain);
        const target = Math.pow(raw, 0.68);
        const k = target > bars[i].value ? 32 : 13;
        bars[i].value += (target - bars[i].value) * (1 - Math.exp(-dt * k));

        const idle = (Math.sin(now * 0.0013 + i * 0.42) * 0.5 + 0.5) * 0.08;
        const amp = Math.max(0.9, (bars[i].value + idle * idleAmount) * maxH);
        const x = i * (barW + gap) + gap / 2;
        ctx.globalAlpha = 0.45 + Math.min(0.55, bars[i].value * 0.9);
        ctx.beginPath();
        ctx.roundRect(x, mid - amp, barW, amp * 2, radius);
        ctx.fill();
      }
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
    };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (document.hidden || !w || !h) {
        last = now;
        return;
      }
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      draw(now, dt);
    };

    if (reduced) draw(performance.now(), 1 / 60);
    else raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mq.removeEventListener?.("change", onMq);
    };
  }, [audioRef]);

  return (
    <div
      className={`relative w-full overflow-hidden ${className}`}
      style={{
        height,
        maskImage:
          "linear-gradient(to right, transparent, black 5%, black 95%, transparent)",
        WebkitMaskImage:
          "linear-gradient(to right, transparent, black 5%, black 95%, transparent)",
      }}
      aria-hidden
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
