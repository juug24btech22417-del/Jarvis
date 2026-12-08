"use client";

import { useEffect, useRef } from "react";
import { useAudioReactivity } from "@/hooks/useAudioReactivity";

/**
 * A thin mirrored ribbon driven by the machine's real audio.
 *
 * The WASAPI loopback meter delivers timestamped 0..1 peaks at ~40Hz. Each x
 * position maps to a moment in that timeline, newest at the right edge, so a
 * beat appears when it is heard rather than after a buffer. A local playhead
 * advances with dt (smooth at 60/144Hz) and is nudged onto the newest sample,
 * which keeps the scroll silky without drifting from the song.
 *
 * Deliberately restrained: one reactor-cyan curve, no glow, no bar grid.
 */

const POINTS = 56;
const WINDOW_MS = 620;
const CYAN = "34, 211, 238";

/** Quadratic-through-midpoints — C¹ continuous without overshoot. */
function trace(ctx: CanvasRenderingContext2D, pts: [number, number][]) {
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y] = pts[i];
    const [nx, ny] = pts[i + 1];
    ctx.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last[0], last[1]);
}

export default function MediaWaveform({
  height = 18,
  className = "",
}: {
  height?: number;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useAudioReactivity();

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

      if (!playhead) playhead = newest;
      playhead += dt * 1000;
      const lag = newest - playhead;
      if (lag > 40) playhead += lag * Math.min(1, dt * 12);
      else if (lag < -90) playhead = newest;

      let peak = 0;
      if (env.length >= 4) {
        const sorted = [...env].sort((a, b) => a - b);
        peak = sorted[Math.floor(sorted.length * 0.8)];
      } else {
        for (let i = 0; i < env.length; i++) if (env[i] > peak) peak = env[i];
      }
      const targetGain = Math.min(8, 1 / Math.max(0.05, peak * 0.8));
      gain += (targetGain - gain) * (1 - Math.exp(-dt * 1.6));

      const mid = h / 2;
      const maxAmp = h * 0.4;
      const active = audio.musicPlaying && !reduced;
      const idleAmount = active ? 0.1 : 1;

      const upper: [number, number][] = [];
      const lower: [number, number][] = [];
      for (let i = 0; i < POINTS; i++) {
        const t = playhead - (1 - i / (POINTS - 1)) * WINDOW_MS;
        const raw = Math.min(1.2, sampleAt(t, env, ts) * gain);
        const idle = (Math.sin(now * 0.0014 + i * 0.22) * 0.5 + 0.5) * 0.9;
        const amp = Math.max(0.7, Math.pow(raw, 0.62) * maxAmp + idle * idleAmount * 0.9);
        const x = (i / (POINTS - 1)) * w;
        upper.push([x, mid - amp]);
        lower.unshift([x, mid + amp]);
      }

      ctx.clearRect(0, 0, w, h);

      ctx.beginPath();
      trace(ctx, upper);
      trace(ctx, lower);

      const fill = ctx.createLinearGradient(0, 0, w, 0);
      fill.addColorStop(0, `rgba(${CYAN}, 0.24)`);
      fill.addColorStop(0.55, `rgba(${CYAN}, 0.42)`);
      fill.addColorStop(1, `rgba(${CYAN}, 0.28)`);
      ctx.fillStyle = fill;
      ctx.fill();

      // Hairline top edge only — no glow, no shadow.
      ctx.beginPath();
      trace(ctx, upper);
      ctx.strokeStyle = `rgba(${CYAN}, 0.65)`;
      ctx.lineWidth = 1;
      ctx.lineJoin = "round";
      ctx.stroke();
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
          "linear-gradient(to right, transparent, black 7%, black 93%, transparent)",
        WebkitMaskImage:
          "linear-gradient(to right, transparent, black 7%, black 93%, transparent)",
      }}
      aria-hidden
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
