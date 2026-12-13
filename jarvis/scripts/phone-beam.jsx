import React from "react";
import { createRoot } from "react-dom/client";
import { VoiceBeam } from "voice-glow";

// A small React layer behind the existing controls. Android's recognizer
// already owns the microphone and reports normalized levels to both views.
window.createVoiceBeam = function (host) {
  const root = createRoot(host);
  const mobile = host.dataset.type === "mobile";
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let sample = 0, sampledAt = 0, started = 0, mode = "idle";
  const level = () => performance.now() - sampledAt < 210 ? sample : 0;

  // voice-glow 0.5 exposes beam movement through the motion getter.
  function motion() {
    if (mode !== "thinking") return null;
    const seconds = (performance.now() - started) / 1000;
    const phase = Math.max(0, seconds - .2) * 2.25;
    const gather = Math.min(1, seconds / .42);
    return {
      gather: gather * gather * (3 - 2 * gather),
      offset: Math.sin(phase) * (mobile ? .48 : .83),
      stretch: Math.abs(Math.cos(phase)) * .7,
      heldLevel: .56,
      cornerFollow: mobile ? 0 : .8,
    };
  }

  function render() {
    const active = mode === "listening" || mode === "thinking";
    host.dataset.mode = mode;
    root.render(
      <VoiceBeam type={mobile ? "mobile" : "default"} colorVariant="mono" theme="dark"
        active={active} paused={document.hidden || reduced.matches}
        level={level} motion={motion} threshold={.06} attack={.085} release={.32}
        strength={mobile ? .92 : .72} idle={.22} distortion={0} bandAberration={.24}
        bend={mobile ? 70 : 38}
        borderRadius={mobile ? 0 : 32} bandOffset={mobile ? -8 : -27}
        bandColors={{ core: "#ffffff", above: "#bcc6d6", mid: "#e7edfa", below: "#8798ae" }}
        style={{ width: "100%", height: "100%", borderRadius: "inherit" }}>
        <div style={{ height: "100%", borderRadius: "inherit" }} />
      </VoiceBeam>
    );
  }
  document.addEventListener("visibilitychange", render);
  reduced.addEventListener("change", render);
  return {
    state(next) {
      if (mode === next) return;
      mode = next;
      started = performance.now();
      if (next === "idle") sample = 0;
      render();
    },
    level(value) {
      sample = Math.max(0, Math.min(1, value));
      sampledAt = performance.now();
    },
  };
};
