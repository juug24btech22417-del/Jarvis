// Tier 1 — Local Reflex Engine (0–50ms, zero LLM calls).
//
// Handles common desktop/system commands deterministically via local grammar
// and native OS FFI before ever touching a cloud model:
//   - Emergency stop / cancel
//   - Volume up / down / mute
//   - Music play / pause / next / previous
//   - Scrolling (up / down / left / right / "a little more")
//   - Window switching / focusing
//   - Launching an app by name
//   - Repeating the last action

import {
  focusWindow,
  launchApp,
  scrollAt,
  sleep,
} from "@/lib/computer/desktop";
import { emergencyStopAll } from "./cancellation";
import { getWorldModel } from "./worldModel";

export interface ReflexResult {
  matched: boolean;
  action?: string;
  reply?: string;
  latencyMs: number;
  ok?: boolean;
}

type InputMod = {
  sendMediaKey: (action: string) => { action: string; ok: boolean };
  keyChord: (spec: string) => { keys: string };
};

let cachedInput: InputMod | null = null;
function getInput(): InputMod {
  if (!cachedInput) {
    cachedInput = require("@/lib/os/input.cjs") as InputMod;
  }
  return cachedInput;
}

/**
 * Attempt to handle a natural-language instruction purely locally (<50ms).
 * Returns `{ matched: false }` when reasoning or cloud tools are needed.
 */
export async function tryReflex(text: string): Promise<ReflexResult> {
  const t0 = performance.now();
  const raw = (text || "").trim();
  const t = raw.toLowerCase().replace(/^(hey\s+)?jarvis[,\s]+/i, "").replace(/[.!?]+$/, "").trim();
  if (!t) return { matched: false, latencyMs: performance.now() - t0 };

  const wm = getWorldModel();

  // 1. Emergency stop / cancel
  if (/^(stop|stop that|cancel|cancel that|abort|halt|freeze|never ?mind)\b/.test(t) && t.length < 36) {
    const stopped = emergencyStopAll("User reflex stop");
    const ms = Number((performance.now() - t0).toFixed(2));
    return {
      matched: true,
      ok: true,
      action: "emergency_stop",
      reply: stopped.length
        ? `Stopped ${stopped.length} active task${stopped.length > 1 ? "s" : ""}.`
        : "Stopped. Nothing is running.",
      latencyMs: ms,
    };
  }

  // 2. Volume control
  if (/^(mute|mute volume|mute audio|silence)\b/.test(t)) {
    getInput().sendMediaKey("mute");
    wm.recordAction({ id: `ref_${Date.now()}`, type: "volume", target: "mute", ok: true, at: Date.now() });
    return { matched: true, ok: true, action: "volume_mute", reply: "Muted audio.", latencyMs: Number((performance.now() - t0).toFixed(2)) };
  }
  if (/^(unmute|unmute volume|unmute audio)\b/.test(t)) {
    getInput().sendMediaKey("mute");
    wm.recordAction({ id: `ref_${Date.now()}`, type: "volume", target: "unmute", ok: true, at: Date.now() });
    return { matched: true, ok: true, action: "volume_unmute", reply: "Unmuted audio.", latencyMs: Number((performance.now() - t0).toFixed(2)) };
  }
  if (/\b(turn up|increase|raise|louder)\b.*\b(volume|sound|audio)\b|\bvolume up\b/.test(t)) {
    for (let i = 0; i < 3; i++) getInput().sendMediaKey("volume-up");
    wm.recordAction({ id: `ref_${Date.now()}`, type: "volume", target: "up", ok: true, at: Date.now() });
    return { matched: true, ok: true, action: "volume_up", reply: "Turned the volume up.", latencyMs: Number((performance.now() - t0).toFixed(2)) };
  }
  if (/\b(turn down|decrease|lower|quieter)\b.*\b(volume|sound|audio)\b|\bvolume down\b/.test(t)) {
    for (let i = 0; i < 3; i++) getInput().sendMediaKey("volume-down");
    wm.recordAction({ id: `ref_${Date.now()}`, type: "volume", target: "down", ok: true, at: Date.now() });
    return { matched: true, ok: true, action: "volume_down", reply: "Turned the volume down.", latencyMs: Number((performance.now() - t0).toFixed(2)) };
  }

  // 3. Media transport (OS-native, zero Spotify OAuth dependency)
  if (/^(?:play|pause|resume)(?:\s+(?:the\s+)?(?:music|song|songs|track|tracks|playback|audio|media|it|this))?$/i.test(t) || /^(?:stop)(?:\s+(?:the\s+)?(?:music|song|songs|track|tracks|playback|audio|media))$/i.test(t)) {
    const act = t.startsWith("stop") ? "stop" : "play-pause";
    getInput().sendMediaKey(act);
    wm.recordAction({ id: `ref_${Date.now()}`, type: "media", target: act, ok: true, at: Date.now() });
    const reply = t.startsWith("pause")
      ? "Paused playback."
      : t.startsWith("resume")
      ? "Resumed playback."
      : act === "stop"
      ? "Stopped playback."
      : "Toggled playback.";
    return { matched: true, ok: true, action: `media_${act}`, reply, latencyMs: Number((performance.now() - t0).toFixed(2)) };
  }
  if (/^(?:next|skip)(?:\s+(?:the\s+)?(?:track|song|music|this|one))?$/i.test(t)) {
    getInput().sendMediaKey("next");
    wm.recordAction({ id: `ref_${Date.now()}`, type: "media", target: "next", ok: true, at: Date.now() });
    return { matched: true, ok: true, action: "media_next", reply: "Skipped to the next track.", latencyMs: Number((performance.now() - t0).toFixed(2)) };
  }
  if (/^(?:previous|prev|last)(?:\s+(?:the\s+)?(?:track|song|music|one))?$|^go back track$/i.test(t)) {
    getInput().sendMediaKey("prev");
    wm.recordAction({ id: `ref_${Date.now()}`, type: "media", target: "prev", ok: true, at: Date.now() });
    return { matched: true, ok: true, action: "media_prev", reply: "Went back to the previous track.", latencyMs: Number((performance.now() - t0).toFixed(2)) };
  }

  // 4. Scrolling ("scroll down", "scroll up", "a little more")
  const scrollMatch = t.match(/^scroll\s+(up|down|left|right)(?:\s+(a\s+bit|a\s+little|more))?/);
  if (scrollMatch) {
    const dir = scrollMatch[1];
    const notches = dir === "up" || dir === "left" ? 4 : -4;
    if (dir === "left" || dir === "right") scrollAt(0, notches);
    else scrollAt(notches, 0);
    wm.recordAction({ id: `ref_${Date.now()}`, type: "scroll", target: dir, ok: true, at: Date.now() });
    return { matched: true, ok: true, action: `scroll_${dir}`, reply: `Scrolled ${dir}.`, latencyMs: Number((performance.now() - t0).toFixed(2)) };
  }
  if (/^(a little more|scroll more|keep scrolling)$/.test(t)) {
    const last = wm.getLastAction();
    if (last?.type === "scroll") {
      const notches = last.target === "up" ? 4 : -4;
      scrollAt(notches, 0);
      return { matched: true, ok: true, action: `scroll_${last.target}`, reply: `Scrolled ${last.target} a little more.`, latencyMs: Number((performance.now() - t0).toFixed(2)) };
    }
  }

  // 5. Window switching ("switch to X", "focus X", "bring up X") — pure single-step commands only
  const switchMatch = t.match(/^(?:switch to|focus|bring up|show)\s+([a-z0-9 ._-]{2,40})$/i);
  if (switchMatch && !/\b(and|then|to)\b/.test(switchMatch[1])) {
    const target = switchMatch[1].trim();
    const hit = await focusWindow(target);
    if (hit) {
      wm.recordAction({ id: `ref_${Date.now()}`, type: "focus_window", target: hit.title, ok: true, at: Date.now() });
      return { matched: true, ok: true, action: "focus_window", reply: `Focused "${hit.title}".`, latencyMs: Number((performance.now() - t0).toFixed(2)) };
    }
  }

  // 6. Simple app launch ("open notepad", "launch calculator") — only when single simple command
  const openMatch = t.match(/^(?:open|launch|start)\s+([a-z0-9 ._-]{2,35})$/i);
  if (openMatch && !/\b(and|then|with|file|url|http)\b/.test(openMatch[1])) {
    const rawApp = openMatch[1].trim();
    const appName = rawApp.replace(/^windows\s+/i, "").trim();
    if (/^settings$/i.test(appName)) {
      const { exec } = await import("child_process");
      exec('cmd.exe /c start "" "ms-settings:"');
      await sleep(300);
      wm.recordAction({ id: `ref_${Date.now()}`, type: "open_app", target: "Windows Settings", ok: true, at: Date.now() });
      return { matched: true, ok: true, action: "open_app", reply: "Opened Windows Settings.", latencyMs: Number((performance.now() - t0).toFixed(2)) };
    }
    // First check if already open
    const existing = await focusWindow(appName);
    if (existing) {
      wm.recordAction({ id: `ref_${Date.now()}`, type: "focus_window", target: existing.title, ok: true, at: Date.now() });
      return { matched: true, ok: true, action: "focus_window", reply: `Focused "${existing.title}".`, latencyMs: Number((performance.now() - t0).toFixed(2)) };
    }
    const launched = await launchApp(appName);
    if (launched) {
      await sleep(300);
      wm.recordAction({ id: `ref_${Date.now()}`, type: "open_app", target: launched, ok: true, at: Date.now() });
      return { matched: true, ok: true, action: "open_app", reply: `Opened ${launched}.`, latencyMs: Number((performance.now() - t0).toFixed(2)) };
    }
  }

  return { matched: false, latencyMs: Number((performance.now() - t0).toFixed(2)) };
}
