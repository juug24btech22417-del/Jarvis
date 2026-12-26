// The phone is plain HTML in a Capacitor WebView. Render ThinkingOrb's
// 64px preset in native canvas pixels to keep the large home orb sharp.
// Extended for JARVIS Relay with all 14 real-time call & agent states.
import { MODE_FRAMES, paintFrame, resolvePreset } from "thinking-orbs/engine";

window.createJarvisOrb = function (canvas, fixedMode) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const presets = {
    idle: resolvePreset("searching", 64),
    incoming: resolvePreset("breathing", 64),
    connecting: resolvePreset("connecting", 64),
    listening: resolvePreset("listening", 64),
    understanding: resolvePreset("working", 64),
    thinking: resolvePreset("working", 64),
    speaking: resolvePreset("listening", 64),
    executing: resolvePreset("working", 64),
    multitasking: resolvePreset("connecting", 64),
    approval: resolvePreset("breathing", 64),
    interrupted: resolvePreset("listening", 64),
    reconnecting: resolvePreset("connecting", 64),
    done: resolvePreset("breathing", 64),
    error: resolvePreset("shaping", 64),
    ended: resolvePreset("breathing", 64),
  };
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let phase = .6, level = 0, input = 0, last = 0, heard = 0, raf = 0;
  let active = false, current = presets[fixedMode] || presets.idle, changeTime = 0;
  let overrideMode = null;

  const ribbon = canvas.id === "orb" && document.querySelector("#ribbon");
  const fabric = ribbon && ribbon.getContext("2d");
  let lastWave = 0;
  function drawRibbon(now) {
    if (!fabric || !ribbon.clientWidth || (!reduced.matches && now - lastWave < 30)) return;
    lastWave = now;
    const dpr = Math.min(devicePixelRatio, 2);
    const width = ribbon.clientWidth, height = ribbon.clientHeight;
    if (ribbon.width !== Math.round(width * dpr) || ribbon.height !== Math.round(height * dpr)) {
      ribbon.width = Math.round(width * dpr);
      ribbon.height = Math.round(height * dpr);
    }
    fabric.setTransform(dpr, 0, 0, dpr, 0, 0);
    fabric.clearRect(0, 0, width, height);
    fabric.fillStyle = "#eef0f5";
    const t = reduced.matches ? 1 : now / 2400;
    const energy = reduced.matches ? 0 : level;
    for (let row = 0; row < 19; row++) {
      const z = row / 18;
      fabric.beginPath();
      for (let x = -4; x < width + 4; x += 6) {
        const u = x / width;
        const wave = Math.sin(5 * u - t + z * 2.6) * .128
          + Math.sin(8 * u + t * .74 - z * 2.3) * .076
          + energy * Math.sin(14 * u - 5 * t + z) * .085;
        const y = height * (.36 + z * z * .38 + wave * (1 + energy * .38));
        const r = .58 + z * .34;
        fabric.moveTo(x + r, y);
        fabric.arc(x, y, r, 0, Math.PI * 2);
      }
      fabric.globalAlpha = (.18 + energy * .13) * Math.sin(Math.PI * z);
      fabric.fill();
    }
  }

  function paintRelayOverlay(mode, t, energy) {
    if (reduced.matches) return;
    ctx.save();
    ctx.translate(32, 32);
    if (mode === "incoming") {
      // Expanding subtle energy pulses
      for (let i = 0; i < 2; i++) {
        const p = (t * 0.65 + i * 0.5) % 1;
        ctx.beginPath();
        ctx.arc(0, 0, 14 + p * 17, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(180,243,211,${(1 - p) * 0.42})`;
        ctx.lineWidth = 0.7;
        ctx.stroke();
      }
    } else if (mode === "connecting" || mode === "reconnecting") {
      ctx.rotate(t * (mode === "reconnecting" ? 0.9 : 1.8));
      ctx.setLineDash(mode === "reconnecting" ? [4, 5] : [14, 7]);
      ctx.beginPath();
      ctx.arc(0, 0, 26, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(235,240,250,0.42)";
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (mode === "speaking") {
      const r = 21 + energy * 7;
      ctx.beginPath();
      for (let a = 0; a <= Math.PI * 2 + 0.1; a += Math.PI / 18) {
        const deform = Math.sin(a * 6 + t * 8) * (0.6 + energy * 2.2);
        const px = Math.cos(a) * (r + deform);
        const py = Math.sin(a) * (r + deform);
        if (a === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.strokeStyle = `rgba(255,255,255,${0.18 + energy * 0.35})`;
      ctx.lineWidth = 0.75;
      ctx.stroke();
    } else if (mode === "executing" || mode === "multitasking") {
      const rings = mode === "multitasking" ? 2 : 1;
      for (let i = 0; i < rings; i++) {
        ctx.save();
        ctx.rotate(t * (i === 0 ? 1.4 : -1.1));
        ctx.scale(1, i === 0 ? 0.55 : 0.72);
        ctx.beginPath();
        ctx.arc(0, 0, 24 + i * 3, 0, Math.PI * 1.4);
        ctx.strokeStyle = "rgba(180,243,211,0.34)";
        ctx.lineWidth = 0.85;
        ctx.stroke();
        ctx.restore();
      }
    } else if (mode === "approval") {
      const pulse = 0.5 + 0.5 * Math.sin(t * 2.2);
      ctx.beginPath();
      ctx.arc(0, 0, 25 + pulse * 3, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255,181,170,${0.22 + pulse * 0.45})`;
      ctx.lineWidth = 1.0;
      ctx.stroke();
    } else if (mode === "error") {
      ctx.beginPath();
      ctx.arc(0, 0, 24, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255,181,170,0.45)";
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }
    ctx.restore();
  }

  function ordered(frame) {
    return frame.dots.slice().sort((a,b) =>
      Math.atan2(a.y - 32, a.x - 32) - Math.atan2(b.y - 32, b.x - 32));
  }
  let displayed, from, to;
  function frameAt(preset) {
    return MODE_FRAMES[preset.mode](64, phase * preset.speed, preset.opts);
  }
  function render(now) {
    raf = 0;
    if (!active || document.hidden) return;
    const mode = overrideMode || fixedMode || document.body.dataset.orb || "idle";
    const next = presets[mode] || presets.idle;
    if (next !== current) {
      current = next;
      if (displayed && !reduced.matches) {
        from = ordered(displayed);
        to = ordered(frameAt(current));
      }
      changeTime = now;
    }
    const dt = Math.min(.05, (now - last) / 1000);
    last = now;
    const reactive = mode === "listening" || mode === "speaking" || mode === "interrupted";
    const target = now - heard < 240 && reactive ? input : 0;
    level += (target - level) * (1 - Math.exp(-dt * (target > level ? 18 : 7)));
    if (!reduced.matches && !from) phase += dt * (mode === "ended" ? 0.3 : 1 + level * .8);
    drawRibbon(now);
    const size = Math.max(64, Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 3)));
    if (canvas.width !== size) canvas.width = canvas.height = size;
    const scale = size / 64;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, 64, 64);
    const collapse = mode === "ended" ? 0.72 : 1;
    const zoom = (reduced.matches ? 1 : .97 + .1 * level) * collapse;
    ctx.translate(32, 32);
    ctx.scale(zoom, zoom);
    ctx.translate(-32, -32);
    const progress = (now - changeTime) / (mode === "interrupted" ? 160 : 480);
    if (from && progress < 1 && !reduced.matches) {
      const count = Math.max(from.length, to.length);
      const dots = [];
      for (let i = 0; i < count; i++) {
        const q = i / count;
        const a = from[Math.floor(q * from.length)], b = to[Math.floor(q * to.length)];
        const u = Math.min(1, Math.max(0, (progress - q * .18) / .82));
        const k = u * u * (3 - 2 * u);
        const bend = Math.sin(k * Math.PI) * .16;
        dots.push({
          x: a.x + (b.x - a.x) * k - (a.y - 32) * bend,
          y: a.y + (b.y - a.y) * k + (a.x - 32) * bend,
          r: a.r + (b.r - a.r) * k,
          white: a.white + (b.white - a.white) * k,
          a: (a.a ?? 1) * (1 - k) + (b.a ?? 1) * k,
          z: a.z + (b.z - a.z) * k,
        });
      }
      displayed = { dots, lines: [] };
    } else {
      from = to = null;
      displayed = frameAt(current);
    }
    paintFrame(ctx, displayed, true);
    paintRelayOverlay(mode, now / 1000, level);
    if (!reduced.matches) wake();
  }
  function wake() {
    if (!raf && active && !document.hidden) raf = requestAnimationFrame(render);
  }
  new IntersectionObserver(([entry]) => { active = entry.isIntersecting; wake(); }).observe(canvas);
  new ResizeObserver(wake).observe(canvas);
  document.addEventListener("visibilitychange", wake);
  reduced.addEventListener("change", wake);
  return {
    wake,
    setMode(m) { overrideMode = m || null; wake(); },
    level(value) { heard = performance.now(); input = value; wake(); },
  };
};
