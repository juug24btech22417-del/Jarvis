"use client";

// Stealth overlay — a hands-free answer pane that is INVISIBLE TO SCREEN SHARE.
//
// The window shell that makes it capture-exempt is overlay/main.js (Electron):
// Windows only applies WDA_EXCLUDEFROMCAPTURE from the process that OWNS the
// window, so the HUD is its own app and this page renders inside it. The page
// never assumes it is safe — the shell measures, and the badge shows the answer.
//
// DESIGN (2026-12)
// ----------------
// The old HUD exposed every feature at once: three toolbars, a mode menu, a
// density switch, a style cycler, four footer buttons and thirteen shortcuts.
// This version keeps ALL of the same behaviour but splits it into two layers:
//
//   • The main panel is just the things you touch during a call — start /
//     stop listening, the answer, one ask box, and a tiny live caption line.
//   • Everything else (modes, answer length, writing style, triggers, notes,
//     facts, privacy, session stats, shortcuts) lives in one Settings drawer
//     with five tabs. Nothing was removed; it just stopped shouting.
//
// Behaviour that makes it feel smart rather than eager is unchanged:
//   • a LIVE CONTEXT BRAIN keeps the last turns, a rolling summary and durable
//     facts, so "what about the second option?" has a second option to refer to
//   • PROACTIVE TRIGGERS classify each heard line (question / follow-up /
//     decision / claim / term) and the user decides per kind whether it is
//     ignored, prepared in the background, or answered outright
//   • INTERRUPTION HANDLING cancels the in-flight answer when a newer question
//     arrives, keeps the partial one as CUT OFF, and marks older answers STALE
//     so the newest answer is always in the reading position

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CaptureSession,
  describeMediaError,
  type CaptureKind,
} from "@/lib/overlay/audio";
import {
  currentExchange,
  detectTopicShift,
  nextTopicLabel,
  rollingWindow,
  splitStreamingAnswer,
  turnsToCompact,
  uid,
  updateFacts,
  type Exchange,
  type Meta,
  type Turn,
} from "@/lib/overlay/contextBrain";
import {
  DENSITIES,
  DENSITY_BY_ID,
  MODE_BY_ID,
  MODES,
  STYLES,
  STYLE_BY_ID,
  type DensityId,
  type ModeId,
  type StyleId,
} from "@/lib/overlay/modes";
import { createBoundedQueue } from "@/lib/overlay/queue";
import {
  modeForDigit,
  resolveCommand,
  SHORTCUTS,
  type CommandId,
} from "@/lib/overlay/shortcuts";
import { compactContext, streamAsk, streamSummarize, transcribeChunk } from "@/lib/overlay/stream";
import { dedupeAgainst, speakerLabel } from "@/lib/overlay/transcript";
import {
  DEFAULT_TRIGGERS,
  detect,
  forAction,
  pickPrimary,
  TRIGGER_META,
  TRIGGER_ORDER,
  type Detection,
  type TriggerKind,
  type TriggerSettings,
} from "@/lib/overlay/triggers";

declare global {
  interface Window {
    /** Injected by overlay/preload.js inside the protected Electron shell. */
    jarvisOverlay?: {
      host: "electron";
      setOpacity(value: number): Promise<{ ok: boolean; opacity?: number }>;
      getStatus(): Promise<{ ok: boolean; value: number | null; name: string }>;
      /** Window geometry in DIP, plus the display scale factor. */
      getBounds(): Promise<{ x: number; y: number; width: number; height: number; scale: number } | null>;
      /** Resize the window from the page's grip; the top-left corner stays put. */
      setSize(size: { width: number; height: number }): Promise<{ ok: boolean; width?: number; height?: number }>;
      /** Resize and reposition — used by the north/west edges, which have to move
       * the window origin so the edge under the cursor follows the cursor. */
      setBounds(box: { x: number; y: number; width: number; height: number }): Promise<{ ok: boolean }>;
      onStatus(cb: (status: { ok: boolean; value: number | null; name: string }) => void): () => void;
      hide(): void;
      focus(): void;
      onFocus(cb: () => void): () => void;
      onCommand(cb: (command: string) => void): () => void;
      copy(text: string): Promise<{ ok: boolean }>;
      close(): void;
    };
  }
}

type Protection = "checking" | "protected" | "off";
type ResizeDir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
type SheetTab = "answer" | "context" | "listening" | "privacy" | "keys";
type Sheet = null | SheetTab;

const MIN_W = 160;
const MIN_H = 120;
const NO_DRAG = "ov-nodrag";

const RESIZE_HANDLES: Array<{
  dir: ResizeDir;
  className: string;
  cursor: string;
  label: string;
}> = [
  { dir: "n", className: "rz-n", cursor: "cursor-ns-resize", label: "Resize from the top edge" },
  { dir: "s", className: "rz-s", cursor: "cursor-ns-resize", label: "Resize from the bottom edge" },
  { dir: "w", className: "rz-w", cursor: "cursor-ew-resize", label: "Resize from the left edge" },
  { dir: "e", className: "rz-e", cursor: "cursor-ew-resize", label: "Resize from the right edge" },
  { dir: "nw", className: "rz-nw", cursor: "cursor-nwse-resize", label: "Resize from the top-left corner" },
  { dir: "ne", className: "rz-ne", cursor: "cursor-nesw-resize", label: "Resize from the top-right corner" },
  { dir: "sw", className: "rz-sw", cursor: "cursor-nesw-resize", label: "Resize from the bottom-left corner" },
  { dir: "se", className: "rz-se", cursor: "cursor-nwse-resize", label: "Resize from the bottom-right corner" },
];

interface PrepSuggestion {
  id: string;
  kind: TriggerKind;
  reason: string;
  text: string;
  status: "loading" | "ready" | "failed";
  answer: string;
  confidence?: Meta["confidence"];
}

type Segment = { kind: "text" | "code"; lang?: string; content: string };

/** Split an answer into prose and code by its ``` fences. Unterminated fences
 * still render as code so a streaming answer never flashes a stray ```. */
function splitFences(raw: string): Segment[] {
  const segments: Segment[] = [];
  let buffer: string[] = [];
  let kind: "text" | "code" = "text";
  let lang: string | undefined;

  const flush = (tail: string) => {
    if (kind === "code") segments.push({ kind, lang, content: tail.replace(/\n$/, "") });
    else if (tail.trim()) segments.push({ kind: "text", content: tail });
  };

  for (const line of raw.split("\n")) {
    const fence = line.match(/^```(.*)$/);
    if (fence) {
      flush(buffer.join("\n"));
      buffer = [];
      if (kind === "text") {
        kind = "code";
        lang = fence[1].trim() || undefined;
      } else {
        kind = "text";
        lang = undefined;
      }
      continue;
    }
    buffer.push(line);
  }
  flush(buffer.join("\n"));
  return segments;
}

function triggerReason(kind: TriggerKind): string {
  return TRIGGER_META[kind].blurb;
}

const SHEET_TABS: Array<{ id: SheetTab; label: string }> = [
  { id: "answer", label: "Answer" },
  { id: "context", label: "Context" },
  { id: "listening", label: "Listening" },
  { id: "privacy", label: "Privacy" },
  { id: "keys", label: "Keys" },
];

const TRIGGER_ACTIONS: Array<{ id: "off" | "prep" | "auto"; label: string; hint: string }> = [
  { id: "off", label: "Off", hint: "Ignore this kind completely" },
  { id: "prep", label: "Prepare", hint: "Write the answer quietly; show a suggestion chip, answer when clicked" },
  { id: "auto", label: "Answer", hint: "Answer immediately" },
];

/* ── Small inline icons (kept as plain strokes, no icon library needed) ──── */

function Icon({ name, className = "" }: { name: "shield" | "shieldOff" | "gear" | "x" | "mic" | "wave" | "send" | "copy" | "check" | "chevron" | "spark"; className?: string }) {
  const common = {
    viewBox: "0 0 20 20",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    className: `ov-ic ${className}`,
    "aria-hidden": true,
  };
  switch (name) {
    case "shield":
      return (
        <svg {...common}>
          <path d="M10 2.5 16 4.6v4.6c0 3.6-2.5 6.6-6 8.3-3.5-1.7-6-4.7-6-8.3V4.6L10 2.5Z" />
          <path d="m7.3 10 1.9 1.9 3.6-3.7" />
        </svg>
      );
    case "shieldOff":
      return (
        <svg {...common}>
          <path d="M10 2.5 16 4.6v4.6c0 3.6-2.5 6.6-6 8.3-3.5-1.7-6-4.7-6-8.3V4.6L10 2.5Z" />
          <path d="m4 4 12 12" />
        </svg>
      );
    case "gear":
      return (
        <svg {...common}>
          <circle cx="10" cy="10" r="2.6" />
          <path d="M10 2.8v1.7M10 15.5v1.7M2.8 10h1.7M15.5 10h1.7M4.9 4.9l1.2 1.2M13.9 13.9l1.2 1.2M15.1 4.9l-1.2 1.2M6.1 13.9l-1.2 1.2" />
        </svg>
      );
    case "x":
      return (
        <svg {...common}>
          <path d="m5 5 10 10M15 5 5 15" />
        </svg>
      );
    case "mic":
      return (
        <svg {...common}>
          <rect x="7.5" y="2.8" width="5" height="8.4" rx="2.5" />
          <path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5" />
        </svg>
      );
    case "wave":
      return (
        <svg {...common}>
          <path d="M3 10h1.6M6.3 6.5v7M9.3 3.8v12.4M12.3 6v8M15.3 8v4M18 10h-1" />
        </svg>
      );
    case "send":
      return (
        <svg {...common}>
          <path d="M3 10h13M11 5l5 5-5 5" />
        </svg>
      );
    case "copy":
      return (
        <svg {...common}>
          <rect x="7" y="7" width="9.5" height="9.5" rx="2" />
          <path d="M13 4.5A1.5 1.5 0 0 0 11.5 3H5a2 2 0 0 0-2 2v6.5A1.5 1.5 0 0 0 4.5 13" />
        </svg>
      );
    case "check":
      return (
        <svg {...common}>
          <path d="m4.5 10.5 3.5 3.5 7.5-8" />
        </svg>
      );
    case "chevron":
      return (
        <svg {...common}>
          <path d="m6 8 4 4 4-4" />
        </svg>
      );
    case "spark":
      return (
        <svg {...common}>
          <path d="M10 2.8 11.7 8l5.3 2-5.3 2L10 17.2 8.3 12 3 10l5.3-2L10 2.8Z" />
        </svg>
      );
  }
}

export default function StealthOverlayPage() {
  // ── Shell / window ───────────────────────────────────────────────────────
  const [protection, setProtection] = useState<Protection>("checking");
  const [protectDetail, setProtectDetail] = useState("");
  const [inShell, setInShell] = useState(false);
  const [opacity, setOpacity] = useState(0.92);
  const opacityTimer = useRef<number | null>(null);

  // ── Brain ────────────────────────────────────────────────────────────────
  const [mode, setMode] = useState<ModeId>("general");
  const [density, setDensity] = useState<DensityId>("brief");
  const [style, setStyle] = useState<StyleId>("quick");
  const [triggers, setTriggers] = useState<TriggerSettings>(DEFAULT_TRIGGERS);
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [facts, setFacts] = useState<string[]>([]);
  const [summary, setSummary] = useState("");
  const [topic, setTopic] = useState("");
  const [prep, setPrep] = useState<PrepSuggestion[]>([]);

  // ── Session ──────────────────────────────────────────────────────────────
  const [listening, setListening] = useState(false);
  const [muted, setMuted] = useState(false);
  const [sourceState, setSourceState] = useState<{ system: boolean; mic: boolean }>({ system: false, mic: false });
  const [speaking, setSpeaking] = useState(false);
  const [status, setStatus] = useState("Ready");
  const [latency, setLatency] = useState<{ ms: number; provider: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [liveId, setLiveId] = useState<string | null>(null);
  const [counts, setCounts] = useState({ heard: 0, silent: 0, filtered: 0, dropped: 0, failed: 0 });

  // ── Panes ────────────────────────────────────────────────────────────────
  const [question, setQuestion] = useState("");
  const [context, setContext] = useState("");
  const [sheet, setSheet] = useState<Sheet>(null);
  const [resizing, setResizing] = useState<ResizeDir | null>(null);
  const [openStale, setOpenStale] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState<string | null>(null);

  // ── Refs ─────────────────────────────────────────────────────────────────
  const questionInput = useRef<HTMLInputElement | null>(null);
  const form = useRef<HTMLFormElement | null>(null);
  const answerRef = useRef<HTMLDivElement | null>(null);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const sessionRef = useRef<CaptureSession | null>(null);
  const queueRef = useRef<ReturnType<typeof createBoundedQueue<{ kind: CaptureKind; blob: Blob }>> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastAskedRef = useRef<string>("");
  const lastHeardRef = useRef<string>("");
  const lastQuestionRef = useRef<string>("");
  const askedRef = useRef<string[]>([]);
  const compactingRef = useRef(false);
  const prepPrefetchRef = useRef(0);
  const systemBarRef = useRef<HTMLSpanElement | null>(null);
  const micBarRef = useRef<HTMLSpanElement | null>(null);
  const systemDotRef = useRef<HTMLSpanElement | null>(null);
  const micDotRef = useRef<HTMLSpanElement | null>(null);
  const streamRef = useRef<{ id: string | null; raw: string; frame: number }>({ id: null, raw: "", frame: 0 });

  const latest = useRef({ mode, density, style, triggers, turns, facts, summary, topic, exchanges, busy, listening, muted, context, protection, sheet, question, sourceState });
  latest.current = { mode, density, style, triggers, turns, facts, summary, topic, exchanges, busy, listening, muted, context, protection, sheet, question, sourceState };

  /** What the status line should say once nothing is being generated. */
  const idleStatus = useCallback(() => {
    const s = latest.current;
    if (!s.listening) return "Ready";
    if (s.muted) return "Muted — nothing is captured";
    if (s.sourceState.system && s.sourceState.mic) return "Listening to the call and your microphone";
    if (s.sourceState.system) return "Listening to the call audio";
    if (s.sourceState.mic) return "Listening to your microphone";
    return "Listening";
  }, []);

  const chooseMode = useCallback((id: ModeId) => {
    const spec = MODE_BY_ID[id];
    setMode(id);
    // A mode carries its own sensible default length — picking MEETING should
    // not then require an extra decision about density.
    setDensity(spec.density);
    setStatus(`${spec.label} mode — ${spec.tagline.toLowerCase()}`);
  }, []);

  const resetBrain = useCallback(() => {
    setExchanges([]);
    setTurns([]);
    setFacts([]);
    setSummary("");
    setTopic("");
    setPrep([]);
    setOpenStale({});
    lastAskedRef.current = "";
    lastHeardRef.current = "";
    lastQuestionRef.current = "";
    askedRef.current = [];
    streamRef.current = { id: null, raw: "", frame: 0 };
  }, []);

  // ── Shell wiring ─────────────────────────────────────────────────────────
  useEffect(() => {
    const host = typeof window !== "undefined" ? window.jarvisOverlay : undefined;
    setInShell(!!host);
    if (!host) {
      setProtection("off");
      setProtectDetail("This is a normal browser window, so screen sharing can see it. Launch with launch-jarvis-overlay.bat to hide it.");
      return;
    }
    const apply = (s: { ok: boolean; value: number | null; name: string }) => {
      const safe = !!s.ok && (s.value === 0x11 || s.value === 0x01);
      setProtection(safe ? "protected" : "off");
      setProtectDetail(s.name);
    };
    void host
      .getStatus()
      .then(apply)
      .catch((e) => setProtectDetail(String(e)));
    return host.onStatus(apply);
  }, []);

  // ── Resizing ─────────────────────────────────────────────────────────────
  const resizeRef = useRef<{
    dir: ResizeDir;
    x: number;
    y: number;
    bx: number;
    by: number;
    width: number;
    height: number;
    scale: number;
    frame: number;
    pending: { x: number; y: number; width: number; height: number } | null;
  } | null>(null);

  const startResize = useCallback(async (e: React.PointerEvent<HTMLDivElement>, dir: ResizeDir) => {
    const host = window.jarvisOverlay;
    if (!host?.getBounds || !host.setBounds) return;
    const bounds = await host.getBounds();
    if (!bounds) return;
    try {
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
    resizeRef.current = {
      dir,
      x: e.screenX,
      y: e.screenY,
      bx: bounds.x,
      by: bounds.y,
      width: bounds.width,
      height: bounds.height,
      scale: bounds.scale || 1,
      frame: 0,
      pending: null,
    };
    setResizing(dir);
  }, []);

  const moveResize = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const s = resizeRef.current;
    if (!s || !window.jarvisOverlay?.setBounds) return;
    const dx = (e.screenX - s.x) / s.scale;
    const dy = (e.screenY - s.y) / s.scale;
    let { width, height } = s;
    let x = s.bx;
    let y = s.by;
    if (s.dir.includes("e")) width = s.width + dx;
    if (s.dir.includes("s")) height = s.height + dy;
    if (s.dir.includes("w")) {
      width = s.width - dx;
      x = s.bx + dx;
    }
    if (s.dir.includes("n")) {
      height = s.height - dy;
      y = s.by + dy;
    }
    if (width < MIN_W) {
      if (s.dir.includes("w")) x += width - MIN_W;
      width = MIN_W;
    }
    if (height < MIN_H) {
      if (s.dir.includes("n")) y += height - MIN_H;
      height = MIN_H;
    }
    s.pending = { x, y, width, height };
    if (!s.frame) {
      s.frame = window.requestAnimationFrame(() => {
        const cur = resizeRef.current;
        if (!cur) return;
        cur.frame = 0;
        const box = cur.pending;
        if (!box) return;
        void window.jarvisOverlay?.setBounds(box).catch(() => {});
      });
    }
  }, []);

  const endResize = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    resizeRef.current = null;
    setResizing(null);
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    } catch {
      /* never captured */
    }
  }, []);

  const resetSize = useCallback(() => {
    void window.jarvisOverlay?.setSize({ width: 460, height: 720 }).catch(() => {});
  }, []);

  const applyOpacity = useCallback((value: number) => {
    setOpacity(value);
    if (opacityTimer.current) window.clearTimeout(opacityTimer.current);
    opacityTimer.current = window.setTimeout(() => {
      void window.jarvisOverlay?.setOpacity(value).catch(() => {});
    }, 120);
  }, []);

  useEffect(() => {
    if (inShell) applyOpacity(opacity);
    // The window is created at 0.92; keep the slider honest on first paint.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inShell]);

  useEffect(() => window.jarvisOverlay?.onFocus(() => questionInput.current?.focus()), []);

  // ── Answering ────────────────────────────────────────────────────────────
  const patchExchange = useCallback((id: string, patch: Partial<Exchange>) => {
    setExchanges((prev) => prev.map((e) => (e.id === id ? { ...e, ...patch } : e)));
  }, []);

  const scheduleFlush = useCallback(() => {
    const s = streamRef.current;
    if (s.frame) return;
    s.frame = window.requestAnimationFrame(() => {
      s.frame = 0;
      const id = streamRef.current.id;
      if (!id) return;
      const { body } = splitStreamingAnswer(streamRef.current.raw);
      patchExchange(id, { answer: body });
    });
  }, [patchExchange]);

  const runAsk = useCallback(
    async (opts: {
      question?: string;
      triggeredBy?: string;
      density?: DensityId;
      style?: StyleId;
      mode?: ModeId;
      expandOf?: { question: string; answer: string };
      replaceId?: string;
      repeated?: boolean;
      summaryCard?: boolean;
    }) => {
      const q = (opts.question ?? "").trim();
      if (!q && !opts.expandOf) return;
      const s = latest.current;

      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      const id = opts.replaceId ?? uid(opts.summaryCard ? "sum" : "x");
      const previous = currentExchange(s.exchanges);
      const shifted = !!q && detectTopicShift(s.topic, q);
      const nextTopic = nextTopicLabel(s.topic, q || previous?.question || "");

      if (opts.replaceId) {
        patchExchange(opts.replaceId, { answer: "", confidence: undefined, missing: [] });
      } else {
        const placeholder: Exchange = {
          id,
          question: opts.summaryCard ? "Summary of this conversation" : q,
          answer: "",
          mode: opts.mode ?? s.mode,
          density: opts.density ?? s.density,
          style: opts.style ?? s.style,
          at: Date.now(),
          topic: nextTopic,
          repeated: opts.repeated,
          expanded: !!opts.expandOf,
          source: opts.summaryCard ? "summary" : opts.triggeredBy ? "heard" : "typed",
        };
        setExchanges((prev) => [
          placeholder,
          ...prev.map((e) => (e.id === id ? e : { ...e, stale: true, staleReason: shifted ? "topic changed" : "earlier" })),
        ]);
        setTopic(nextTopic);
      }

      streamRef.current = { id, raw: "", frame: 0 };
      setLiveId(id);
      setBusy(true);
      setStatus(opts.summaryCard ? "Summarising…" : opts.expandOf ? "Going deeper…" : "Answering…");
      if (q) lastAskedRef.current = q;
      if (q && !askedRef.current.includes(q)) askedRef.current = [...askedRef.current, q].slice(-40);
      lastQuestionRef.current = q || previous?.question || lastQuestionRef.current;

      const body = {
        question: q || previous?.question || "",
        mode: opts.mode ?? s.mode,
        density: opts.density ?? s.density,
        style: opts.style ?? s.style,
        facts: s.facts.length ? s.facts : undefined,
        summary: s.summary || undefined,
        recent: rollingWindow(s.turns).map((t) => ({ role: t.role, text: t.text })),
        persona: s.context.trim() || undefined,
        expandOf: opts.expandOf,
        triggeredBy: opts.triggeredBy,
      };

      const finish = (patch: Partial<Exchange>) => {
        streamRef.current = { id: null, raw: "", frame: 0 };
        patchExchange(id, patch);
        setLiveId(null);
        setBusy(false);
      };

      try {
        await streamAsk(
          body,
          {
            onStart: () => setStatus(opts.summaryCard ? "Summarising…" : "Answering…"),
            onFirstToken: (ms) => setLatency({ ms, provider: "" }),
            onDelta: (text) => {
              streamRef.current.raw += text;
              scheduleFlush();
            },
            onDone: ({ text, meta }) => {
              const { body: clean, meta: parsed } = splitStreamingAnswer(text, false);
              const info = meta ?? parsed;
              const finalText = opts.replaceId ? text : clean || text;
              if (!finalText.trim()) {
                setExchanges((prev) => prev.filter((e) => e.id !== id));
                streamRef.current = { id: null, raw: "", frame: 0 };
                setLiveId(null);
                setBusy(false);
                setStatus(idleStatus());
                return;
              }
              finish({
                answer: splitStreamingAnswer(finalText, false).body || finalText,
                confidence: info?.confidence,
                missing: info?.missing,
                topic: info?.topic || undefined,
              });
              setStatus(opts.summaryCard ? "Summary ready" : idleStatus());

              if (info?.facts?.length) setFacts((f) => updateFacts(f, info.facts));
              if (info?.topic) setTopic(info.topic);

              if (!compactingRef.current && turnsToCompact(latest.current.turns) > 0) {
                compactingRef.current = true;
                const older = latest.current.turns.slice(0, latest.current.turns.length - 10);
                void compactContext({
                  intent: "compact",
                  turns: older,
                  summary: latest.current.summary,
                  mode: latest.current.mode,
                })
                  .then((r) => {
                    if (!r) return;
                    if (r.summary) setSummary(r.summary);
                    if (r.facts.length) setFacts((f) => updateFacts(f, r.facts));
                  })
                  .finally(() => {
                    compactingRef.current = false;
                  });
              }
            },
            onError: (message) => {
              setStatus(`Error: ${message.slice(0, 90)}`);
              const partial = splitStreamingAnswer(streamRef.current.raw, false).body;
              if (partial.trim()) finish({ answer: partial, partial: true });
              else {
                setExchanges((prev) => prev.filter((e) => e.id !== id));
                streamRef.current = { id: null, raw: "", frame: 0 };
                setLiveId(null);
                setBusy(false);
              }
            },
          },
          ctrl.signal
        );
      } catch (e) {
        if ((e as Error)?.name === "AbortError") {
          const partial = splitStreamingAnswer(streamRef.current.raw, false).body;
          streamRef.current = { id: null, raw: "", frame: 0 };
          if (partial.trim()) finish({ answer: partial, partial: true, stale: true });
          else setExchanges((prev) => prev.filter((x) => x.id !== id));
          setLiveId(null);
          setBusy(false);
          return;
        }
        finish({ answer: "", partial: true, stale: true });
        setStatus(`Error: ${String(e).slice(0, 90)}`);
      } finally {
        if (abortRef.current === ctrl) abortRef.current = null;
        requestAnimationFrame(() => answerRef.current?.scrollTo({ top: 0 }));
      }
    },
    [patchExchange, scheduleFlush, idleStatus]
  );

  // ── Proactive triggers ───────────────────────────────────────────────────
  const prefetch = useCallback((d: Detection) => {
    if (prepPrefetchRef.current >= 2) return;
    const id = uid("prep");
    setPrep((prev) => [
      ...prev.slice(-3),
      { id, kind: d.kind, reason: d.reason, text: d.text, status: "loading", answer: "" },
    ]);
    prepPrefetchRef.current++;
    const s = latest.current;
    void streamAsk(
      {
        question: d.text,
        mode: s.mode,
        density: "line",
        style: "quick",
        facts: s.facts.length ? s.facts : undefined,
        summary: s.summary || undefined,
        recent: rollingWindow(s.turns).map((t) => ({ role: t.role, text: t.text })),
        persona: s.context.trim() || undefined,
        triggeredBy: triggerReason(d.kind),
      },
      {
        onDone: ({ text, meta }) => {
          const { body, meta: parsed } = splitStreamingAnswer(text, false);
          const clean = body || text;
          setPrep((prev) =>
            prev.map((p) =>
              p.id === id
                ? clean.trim()
                  ? { ...p, status: "ready", answer: clean, confidence: (meta ?? parsed)?.confidence }
                  : { ...p, status: "failed" }
                : p
            )
          );
        },
        onError: () => setPrep((prev) => prev.map((p) => (p.id === id ? { ...p, status: "failed" } : p))),
      }
    ).finally(() => {
      prepPrefetchRef.current = Math.max(0, prepPrefetchRef.current - 1);
    });
  }, []);

  const onHeard = useCallback(
    (kind: CaptureKind, rawText: string) => {
      const text = dedupeAgainst(lastHeardRef.current, rawText);
      if (!text) return;
      lastHeardRef.current = text;

      const turn: Turn = {
        id: uid("t"),
        role: kind === "mic" ? "you" : "them",
        text,
        at: Date.now(),
        via: kind,
      };
      const withTurn = [...latest.current.turns, turn];
      setTurns(withTurn);
      setCounts((c) => ({ ...c, heard: c.heard + 1 }));
      requestAnimationFrame(() => transcriptRef.current?.scrollTo({ top: 1e6 }));

      const s = latest.current;
      const detections = detect(text, { topic: s.topic, asked: askedRef.current, listening: s.listening });
      if (!detections.length) return;

      const auto = forAction(detections, s.triggers, "auto");
      const primary = pickPrimary(auto);
      if (primary && !s.busy) {
        void runAsk({ question: primary.text, triggeredBy: triggerReason(primary.kind) });
      }
      for (const d of forAction(detections, s.triggers, "prep").slice(0, 1)) {
        if (d.score >= 0.45) prefetch(d);
      }
    },
    [prefetch, runAsk]
  );

  // ── Listening ────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!listening) {
      sessionRef.current?.stop();
      sessionRef.current = null;
      return;
    }
    let cancelled = false;
    setStatus("Opening audio…");

    const queue = createBoundedQueue<{ kind: CaptureKind; blob: Blob }>(
      async ({ kind, blob }) => {
        const result = await transcribeChunk(blob, { mode: latest.current.mode, kind });
        if (!result.ok) {
          setCounts((c) => {
            if (c.failed === 0) {
              const detail = (result.error || "unknown error").slice(0, 90);
              setStatus(`Transcription failing: ${detail}`);
            }
            return { ...c, failed: c.failed + 1 };
          });
          return;
        }
        if (result.filtered) {
          setCounts((c) => ({ ...c, filtered: c.filtered + 1 }));
          return;
        }
        onHeard(kind, result.text);
      },
      { concurrency: 2, maxPending: 3, onDrop: () => setCounts((c) => ({ ...c, dropped: c.dropped + 1 })) }
    );
    queueRef.current = queue;

    const paint = (el: HTMLSpanElement | null, level: number) => {
      if (el) el.style.transform = `scaleX(${level.toFixed(3)})`;
    };
    const paintDot = (el: HTMLSpanElement | null, live: boolean) => {
      if (el) el.dataset.live = live ? "1" : "0";
    };

    const session = new CaptureSession({
      chunkMs: 5000,
      minSpeechMs: 420,
      handlers: {
        onStatus: (text, tone) => setStatus(tone === "warn" ? text.charAt(0).toUpperCase() + text.slice(1) : text.charAt(0).toUpperCase() + text.slice(1)),
        onLevel: (kind, level, live) => {
          if (kind === "system") {
            paint(systemBarRef.current, level);
            paintDot(systemDotRef.current, live);
          } else {
            paint(micBarRef.current, level);
            paintDot(micDotRef.current, live);
          }
          setSpeaking(live);
        },
        onChunk: (kind, blob) => queue.push({ kind, blob }),
        onSkipped: () => setCounts((c) => ({ ...c, silent: c.silent + 1 })),
        onError: (message) => setStatus(message),
        onStarted: (state) => {
          setSourceState(state);
          setMuted(false);
        },
        onEars: (state) => setSourceState(state),
      },
    });
    sessionRef.current = session;

    void session
      .start()
      .then((res) => {
        if (cancelled) {
          session.stop();
          return;
        }
        setSourceState({ system: res.system, mic: res.mic });
        if (res.errors.length && !res.system && !res.mic) {
          setStatus(`Nothing to listen to — ${res.errors.join("; ")}`);
          setListening(false);
          return;
        }
        if (res.system && res.mic) setStatus("Listening to the call and your microphone");
        else if (res.system) setStatus("Listening to the call audio");
        else if (res.mic) setStatus("Listening to your microphone");
      })
      .catch((e) => {
        setStatus(`Could not start listening: ${describeMediaError(e)}`);
        setListening(false);
      });

    return () => {
      cancelled = true;
      queue.clear();
      session.stop();
      sessionRef.current = null;
    };
  }, [listening, onHeard]);

  const toggleListen = useCallback(() => {
    setListening((v) => {
      if (v) {
        setStatus("Ready");
        setSourceState({ system: false, mic: false });
        setSpeaking(false);
      } else {
        setStatus("Opening audio…");
      }
      return !v;
    });
  }, []);

  const toggleMute = useCallback(() => {
    setMuted((v) => {
      const next = !v;
      sessionRef.current?.setMuted(next);
      return next;
    });
  }, []);

  // ── Actions ──────────────────────────────────────────────────────────────
  const clearPane = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setExchanges([]);
    setQuestion("");
    setPrep([]);
    setOpenStale({});
    streamRef.current = { id: null, raw: "", frame: 0 };
    setLiveId(null);
    setBusy(false);
    setStatus(latest.current.listening ? "Cleared — still listening" : "Ready");
  }, []);

  const clearHistory = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    resetBrain();
    setCounts({ heard: 0, silent: 0, filtered: 0, dropped: 0, failed: 0 });
    setContext("");
    setQuestion("");
    setLiveId(null);
    setBusy(false);
    queueRef.current?.clear();
    setStatus(latest.current.listening ? "History cleared — still listening" : "Ready");
  }, [resetBrain]);

  const copyText = useCallback(async (key: string, text: string) => {
    const flash = () => {
      setCopied(key);
      window.setTimeout(() => setCopied((c) => (c === key ? null : c)), 1400);
    };
    try {
      if (window.jarvisOverlay?.copy) {
        const res = await window.jarvisOverlay.copy(text);
        if (res?.ok) return flash();
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return flash();
      }
      throw new Error("no clipboard api");
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.cssText = "position:fixed;top:-1000px;opacity:0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        if (ok) return flash();
      } catch {
        /* fall through */
      }
      setStatus("Clipboard blocked — select the text instead");
    }
  }, []);

  const showPrep = useCallback(
    (p: PrepSuggestion) => {
      if (!p.answer.trim()) {
        void runAsk({ question: p.text, triggeredBy: triggerReason(p.kind) });
        return;
      }
      const id = uid("x");
      setExchanges((prev) => [
        {
          id,
          question: p.text,
          answer: p.answer,
          mode: latest.current.mode,
          density: "line",
          style: "quick",
          at: Date.now(),
          confidence: p.confidence,
          topic: latest.current.topic,
          source: "heard",
        },
        ...prev.map((e) => ({ ...e, stale: true, staleReason: "earlier" })),
      ]);
      setPrep((prev) => prev.filter((x) => x.id !== p.id));
      setStatus(idleStatus());
    },
    [runAsk, idleStatus]
  );

  const deepen = useCallback(
    (ex: Exchange) => {
      void runAsk({
        question: ex.question,
        expandOf: { question: ex.question, answer: ex.answer },
        density: "deep",
        mode: latest.current.mode,
        replaceId: ex.id,
      });
    },
    [runAsk]
  );

  const repeatLast = useCallback(() => {
    const last = latest.current.exchanges[0];
    const q = last?.question || lastQuestionRef.current;
    if (!q) {
      setStatus("Nothing to repeat yet");
      return;
    }
    void runAsk({ question: q, density: "line", repeated: true });
  }, [runAsk]);

  const summarize = useCallback(async () => {
    const s = latest.current;
    if (!s.turns.length && !s.exchanges.length) {
      setStatus("Nothing to summarise yet — start listening first");
      return;
    }
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const id = uid("sum");
    streamRef.current = { id, raw: "", frame: 0 };
    setLiveId(id);
    setBusy(true);
    setStatus("Summarising…");
    setExchanges((prev) => [
      {
        id,
        question: "Summary of this conversation",
        answer: "",
        mode: s.mode,
        density: "brief",
        style: "quick",
        at: Date.now(),
        source: "summary",
      },
      ...prev.map((e) => ({ ...e, stale: true, staleReason: "earlier" })),
    ]);

    try {
      await streamSummarize(
        {
          intent: "summary",
          mode: s.mode,
          turns: s.turns,
          exchanges: s.exchanges.slice(0, 8).map((e) => ({ question: e.question, answer: e.answer })),
          summary: s.summary || undefined,
        },
        {
          onFirstToken: (ms) => setLatency({ ms, provider: "" }),
          onDelta: (text) => {
            streamRef.current.raw += text;
            scheduleFlush();
          },
          onDone: ({ text }) => {
            const { body: clean } = splitStreamingAnswer(text, false);
            const final = clean || text;
            if (!final.trim()) {
              setExchanges((prev) => prev.filter((e) => e.id !== id));
            } else {
              patchExchange(id, { answer: final });
            }
            streamRef.current = { id: null, raw: "", frame: 0 };
            setLiveId(null);
            setBusy(false);
            setStatus("Summary ready");
          },
          onError: (message) => {
            setStatus(`Summary failed: ${message.slice(0, 80)}`);
            setExchanges((prev) => prev.filter((e) => e.id !== id));
            streamRef.current = { id: null, raw: "", frame: 0 };
            setLiveId(null);
            setBusy(false);
          },
        },
        ctrl.signal
      );
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") setStatus(`Summary failed: ${String(e).slice(0, 80)}`);
      setBusy(false);
      setLiveId(null);
    }
  }, [patchExchange, scheduleFlush]);

  const submitQuestion = useCallback(
    (raw: string) => {
      const q = raw.trim();
      if (!q) return;
      setQuestion("");
      setTurns((prev) => [...prev, { id: uid("t"), role: "you", text: q, at: Date.now(), via: "typed" }]);
      void runAsk({ question: q });
    },
    [runAsk]
  );

  const askNow = useCallback(() => {
    const q = question.trim();
    if (q) {
      submitQuestion(q);
      return;
    }
    const pending = prep.find((p) => p.text);
    const last = latest.current.exchanges.find((e) => !e.stale) ?? latest.current.exchanges[0];
    const q2 = pending?.text || last?.question;
    if (!q2) {
      questionInput.current?.focus();
      setStatus("Nothing pending — type or say something first");
      return;
    }
    void runAsk({ question: q2, triggeredBy: "you asked for it now" });
  }, [prep, question, runAsk, submitQuestion]);

  const cycleDensity = useCallback(() => {
    const order = DENSITIES.map((d) => d.id);
    const next = order[(order.indexOf(latest.current.density) + 1) % order.length];
    setDensity(next);
    setStatus(`Answer length: ${DENSITY_BY_ID[next].label.toLowerCase()}`);
  }, []);

  const runCommand = useCallback(
    (cmd: CommandId) => {
      switch (cmd) {
        case "toggle-listen":
          toggleListen();
          break;
        case "toggle-mute":
          toggleMute();
          break;
        case "ask-now":
          askNow();
          break;
        case "repeat":
          repeatLast();
          break;
        case "expand": {
          const cur = currentExchange(latest.current.exchanges);
          if (cur) deepen(cur);
          break;
        }
        case "summarize":
          void summarize();
          break;
        case "cycle-density":
          cycleDensity();
          break;
        case "clear-all":
          clearHistory();
          break;
        case "focus-ask":
          if (latest.current.sheet) setSheet(null);
          window.jarvisOverlay?.focus();
          questionInput.current?.focus();
          break;
        case "toggle-privacy":
          setSheet((s) => (s === "privacy" ? null : "privacy"));
          break;
        case "toggle-context":
          setSheet((s) => (s === "context" ? null : "context"));
          break;
        case "help":
          setSheet((s) => (s === "keys" ? null : "keys"));
          break;
        case "hide":
          if (latest.current.sheet) setSheet(null);
          else window.jarvisOverlay?.hide();
          break;
        case "close":
          window.jarvisOverlay?.close();
          break;
      }
    },
    [askNow, clearHistory, cycleDensity, deepen, repeatLast, summarize, toggleListen, toggleMute]
  );

  const commandRef = useRef(runCommand);
  commandRef.current = runCommand;

  useEffect(() => {
    const off = window.jarvisOverlay?.onCommand?.((command) => commandRef.current(command as CommandId));
    return () => off?.();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");

      const cmd = resolveCommand(e);
      if (cmd) {
        e.preventDefault();
        e.stopPropagation();
        commandRef.current(cmd);
        return;
      }
      const modeIndex = modeForDigit(e);
      if (modeIndex !== null && MODES[modeIndex]) {
        e.preventDefault();
        chooseMode(MODES[modeIndex].id);
        return;
      }
      // With the Settings drawer open, plain letters belong to it (not to the
      // hidden ask box), and focus stays where the user put it.
      if (latest.current.sheet) return;
      if (typing) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      // Type to ask: focus is usually in the call app, so the first keystroke
      // lands here instead of nowhere.
      const input = questionInput.current;
      if (!input) return;
      if (e.key.length === 1) {
        e.preventDefault();
        input.focus();
        setQuestion((q) => q + e.key);
      } else if (e.key === "Backspace") {
        e.preventDefault();
        input.focus();
        setQuestion((q) => q.slice(0, -1));
      } else if (e.key === "Enter") {
        e.preventDefault();
        form.current?.requestSubmit();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [chooseMode]);

  // A gentle nudge if listening and nothing has been heard yet.
  useEffect(() => {
    if (!listening) return;
    const t = window.setTimeout(() => {
      if (counts.heard === 0 && counts.silent === 0) {
        setStatus("Listening — play the call audio and speech will appear here");
      }
    }, 8000);
    return () => window.clearTimeout(t);
  }, [listening, counts.heard, counts.silent]);

  // ── Test seam (?test=1) ──────────────────────────────────────────────────
  const testSeam = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("test");
  useEffect(() => {
    if (!testSeam) return;
    const seam = {
      hear: (kind: CaptureKind, text: string) => onHeard(kind, text),
      ask: runAsk,
      brain: () => ({
        facts: latest.current.facts,
        summary: latest.current.summary,
        topic: latest.current.topic,
        turns: latest.current.turns.length,
        exchanges: latest.current.exchanges,
        triggers: latest.current.triggers,
        status,
        sheet: latest.current.sheet,
        listening: latest.current.listening,
        mode: latest.current.mode,
        density: latest.current.density,
      }),
      setTriggers: (t: TriggerSettings) => setTriggers(t),
      setMode: (m: ModeId) => chooseMode(m),
      setDensity: (d: DensityId) => setDensity(d),
      setStyle: (st: StyleId) => setStyle(st),
      setSheet: (s: Sheet) => setSheet(s),
    };
    (window as unknown as { jarvisOverlayTest?: typeof seam }).jarvisOverlayTest = seam;
    return () => {
      delete (window as unknown as { jarvisOverlayTest?: typeof seam }).jarvisOverlayTest;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testSeam, onHeard, runAsk, chooseMode, status]);

  const current = exchanges[0];
  const stale = exchanges.slice(1);
  const protectedOk = protection === "protected";
  const activePrep = useMemo(() => prep.filter((p) => p.status !== "failed"), [prep]);
  const lastTurn = turns[turns.length - 1];
  const modeSpec = MODE_BY_ID[mode];
  const densitySpec = DENSITY_BY_ID[density];
  const styleSpec = STYLE_BY_ID[style];

  const stateLabel = muted ? "Muted" : busy ? "Thinking" : listening ? "Listening" : "Ready";
  const stateTone = muted ? "dim" : busy ? "accent" : listening ? "accent" : "dim";
  const title = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();
  const ctxLeft = `${title(modeSpec.label)} · ${title(densitySpec.label)} · ${title(styleSpec.label)}`;
  const ctxRight = `${context.trim() ? "Notes attached" : "Add notes"}${facts.length ? ` · ${facts.length} ${facts.length === 1 ? "fact" : "facts"}` : ""}`;
  const sourceLabel =
    current?.source === "summary" ? "Summary" : current?.source === "heard" ? "Heard in the call" : "You asked";
  const currentMode = current ? MODE_BY_ID[current.mode as ModeId]?.label ?? current.mode : "";
  const currentDensity = current ? DENSITY_BY_ID[current.density as DensityId]?.label ?? current.density : "";

  return (
    <div className="ov-root">
      <style>{OVERLAY_CSS}</style>

      {/* ── Toolbar: drag handle + state + screen-share status ──────────── */}
      <header className={`ov-head ${inShell ? "ov-drag" : ""}`} title={inShell ? "Drag here to move the window" : undefined}>
        <div className="ov-brand">
          <span className={`ov-state ov-state-${stateTone}`}>
            <span className="ov-dot" />
          </span>
          <span className="ov-wordmark">Jarvis</span>
          <span className="ov-state-text">{stateLabel}</span>
        </div>
        <div className="ov-head-right">
          <button
            type="button"
            className={`ov-badge ${protectedOk ? "ov-badge-safe" : protection === "off" ? "ov-badge-risk" : ""} ${NO_DRAG}`}
            onClick={() => setSheet((s) => (s === "privacy" ? null : "privacy"))}
            title={protectedOk ? "This window is hidden from screen sharing. Click for details." : protectDetail || "Checking screen-share protection…"}
          >
            <Icon name={protectedOk ? "shield" : "shieldOff"} />
            <span className="ov-badge-text">
              {protectedOk ? "Hidden from share" : protection === "off" ? "Visible in share" : "Checking…"}
            </span>
          </button>
          <button
            type="button"
            className={`ov-icon-btn ${sheet ? "is-active" : ""} ${NO_DRAG}`}
            onClick={() => setSheet((s) => (s ? null : "answer"))}
            title={sheet ? "Close settings" : "Settings — answer style, context, listening, privacy, keys"}
            aria-label={sheet ? "Close settings" : "Open settings"}
            aria-expanded={!!sheet}
          >
            <Icon name={sheet ? "x" : "gear"} />
          </button>
          {inShell && !sheet && (
            <button
              type="button"
              className={`ov-icon-btn ${NO_DRAG}`}
              onClick={() => window.jarvisOverlay?.close()}
              title="Close the overlay (Ctrl+Shift+H hides it instead)"
              aria-label="Close overlay"
            >
              <Icon name="x" />
            </button>
          )}
        </div>
      </header>

      {/* ── Context bar: what Jarvis is using right now ─────────────────── */}
      {!sheet && (
        <div className={`ov-ctxbar ${NO_DRAG}`}>
          <button
            type="button"
            className="ov-ctx-btn"
            onClick={() => setSheet("answer")}
            title="Answer style — mode, length and writing style"
          >
            <span className="ov-ctx-key">Answer</span>
            <span className="ov-ctx-val">{ctxLeft}</span>
          </button>
          <button
            type="button"
            className="ov-ctx-btn"
            onClick={() => setSheet("context")}
            title="What Jarvis knows — notes, remembered facts and the running summary"
          >
            <span className="ov-ctx-val">{ctxRight}</span>
            <Icon name="chevron" />
          </button>
        </div>
      )}

      {/* ── Settings drawer ─────────────────────────────────────────────── */}
      {sheet && (
        <div className={`ov-drawer ${NO_DRAG}`} role="dialog" aria-label="Settings">
          <div className="ov-tabs-wrap">
            <div className="ov-tabs" role="tablist">
              {SHEET_TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={sheet === t.id}
                  className={`ov-tab ${sheet === t.id ? "is-active" : ""}`}
                  onClick={() => setSheet(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="ov-drawer-body">
            {sheet === "answer" && (
              <>
                <h2 className="ov-title">Answer style</h2>
                <p className="ov-lead">A mode sets the shape and the starting length of every answer.</p>

                <div className="ov-label">Mode</div>
                <div className="ov-group ov-mode-list">
                  {MODES.map((m, i) => (
                    <button
                      key={m.id}
                      type="button"
                      className={`ov-mode ${mode === m.id ? "is-active" : ""}`}
                      onClick={() => chooseMode(m.id)}
                    >
                      <span className="ov-mode-main">
                        <span className="ov-mode-name">{title(m.label)}</span>
                        <span className="ov-mode-desc">{m.tagline}</span>
                      </span>
                      <span className="ov-mode-side">
                        {mode === m.id ? <Icon name="check" /> : <span className="ov-kbd">Alt {i + 1}</span>}
                      </span>
                    </button>
                  ))}
                </div>

                <div className="ov-label">Length</div>
                <div className="ov-seg" role="group" aria-label="Answer length">
                  {DENSITIES.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      title={d.instruction}
                      aria-pressed={density === d.id}
                      className={density === d.id ? "is-active" : ""}
                      onClick={() => {
                        setDensity(d.id);
                        setStatus(`Answer length: ${title(d.label)}`);
                      }}
                    >
                      {title(d.label)}
                    </button>
                  ))}
                </div>

                <div className="ov-label">Writing style</div>
                <div className="ov-group ov-mode-list">
                  {STYLES.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className={`ov-mode ${style === s.id ? "is-active" : ""}`}
                      onClick={() => {
                        setStyle(s.id);
                        setStatus(`Style: ${title(s.label)} — ${s.tagline.toLowerCase()}`);
                      }}
                    >
                      <span className="ov-mode-main">
                        <span className="ov-mode-name">{title(s.label)}</span>
                        <span className="ov-mode-desc">{s.tagline}</span>
                      </span>
                      <span className="ov-mode-side">{style === s.id && <Icon name="check" />}</span>
                    </button>
                  ))}
                </div>
              </>
            )}

            {sheet === "context" && (
              <>
                <h2 className="ov-title">Context</h2>
                <p className="ov-lead">What Jarvis knows about you and this conversation. Notes are sent with every question.</p>

                <div className="ov-label">Notes for Jarvis</div>
                <textarea
                  value={context}
                  onChange={(e) => setContext(e.target.value)}
                  placeholder="Your CV, the job description, product notes, the brief…"
                  className="ov-textarea"
                />
                <div className="ov-hint">{context.trim() ? `${context.trim().length} characters attached to every question` : "Nothing attached yet"}</div>

                <div className="ov-label">Learned in this conversation</div>
                <div className="ov-group">
                  <div className="ov-row">
                    <span className="ov-row-key">Topic</span>
                    <span className="ov-row-val">{topic || "—"}</span>
                  </div>
                  <div className="ov-row ov-row-col">
                    <span className="ov-row-key">Facts</span>
                    {facts.length ? (
                      <ul className="ov-facts">
                        {facts.map((f, i) => (
                          <li key={i}>{f}</li>
                        ))}
                      </ul>
                    ) : (
                      <span className="ov-muted">Names, roles, numbers and decisions appear here as the call goes on.</span>
                    )}
                  </div>
                  <div className="ov-row ov-row-col">
                    <span className="ov-row-key">Running summary</span>
                    <span className={summary ? "ov-row-val ov-pre" : "ov-muted"}>
                      {summary || "Older parts of the conversation are folded in here automatically."}
                    </span>
                  </div>
                  <div className="ov-row ov-row-col">
                    <span className="ov-row-key">
                      Transcript sent ({rollingWindow(turns).length} of {turns.length})
                    </span>
                    <div className="ov-transcript-mini">
                      {rollingWindow(turns).length ? (
                        rollingWindow(turns).map((t) => (
                          <div key={t.id}>
                            <span className={t.role === "them" ? "ov-who-them" : "ov-who-you"}>
                              {t.role === "them" ? "Call" : "You"}
                            </span>{" "}
                            {t.text}
                          </div>
                        ))
                      ) : (
                        <span className="ov-muted">Nothing heard yet.</span>
                      )}
                    </div>
                  </div>
                </div>
              </>
            )}

            {sheet === "listening" && (
              <>
                <h2 className="ov-title">Listening</h2>
                <p className="ov-lead">Jarvis hears the call audio, so it works even with no working microphone. A microphone is used too when one exists.</p>

                <div className="ov-label">Hearing now</div>
                <div className="ov-group">
                  <div className="ov-ear">
                    <span className="ov-ear-dot" data-live={sourceState.system && !muted && listening ? "1" : "0"} />
                    <span className="ov-ear-name">Call audio</span>
                    {sourceState.system && listening && !muted ? (
                      <Meter barRef={systemBarRef} dotRef={systemDotRef} />
                    ) : (
                      <span className="ov-ear-off">Off</span>
                    )}
                  </div>
                  <div className="ov-ear">
                    <span className="ov-ear-dot" data-live={sourceState.mic && !muted && listening ? "1" : "0"} />
                    <span className="ov-ear-name">Microphone</span>
                    {sourceState.mic && listening && !muted ? (
                      <Meter barRef={micBarRef} dotRef={micDotRef} />
                    ) : (
                      <span className="ov-ear-off">{listening ? "Not in use" : "Off"}</span>
                    )}
                  </div>
                </div>

                <div className="ov-label">Answers on its own</div>
                <div className="ov-group">
                  {TRIGGER_ORDER.map((kind) => (
                    <div key={kind} className="ov-trigger">
                      <span className="ov-trigger-name" title={TRIGGER_META[kind].blurb}>
                        {title(TRIGGER_META[kind].label)}
                      </span>
                      <div className="ov-seg ov-seg-sm" role="group" aria-label={TRIGGER_META[kind].label}>
                        {TRIGGER_ACTIONS.map((a) => (
                          <button
                            key={a.id}
                            type="button"
                            title={a.hint}
                            aria-pressed={triggers[kind] === a.id}
                            className={triggers[kind] === a.id ? "is-active" : ""}
                            onClick={() => setTriggers((t) => ({ ...t, [kind]: a.id }))}
                          >
                            {a.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="ov-hint">
                  Prepare writes the answer quietly and shows a small suggestion chip. Nothing changes on screen until you tap it.
                </div>

                <div className="ov-label">Appearance</div>
                <div className="ov-group">
                  <div className="ov-opacity">
                    <span className="ov-row-key">Opacity</span>
                    <input
                      type="range"
                      min={25}
                      max={100}
                      value={Math.round(opacity * 100)}
                      onChange={(e) => applyOpacity(Number(e.target.value) / 100)}
                      aria-label="Window opacity"
                    />
                    <span className="ov-opacity-val">{Math.round(opacity * 100)}%</span>
                  </div>
                </div>
                <div className="ov-hint">Press Esc to hide the panel. Ctrl+Shift+H brings it back.</div>

                <div className="ov-label">This session</div>
                <div className="ov-group">
                  <dl className="ov-stats">
                    <dt>Lines with speech</dt>
                    <dd>{counts.heard}</dd>
                    <dt>Silent rounds skipped</dt>
                    <dd>{counts.silent}</dd>
                    <dt>Noise filtered out</dt>
                    <dd>{counts.filtered}</dd>
                    <dt>Failed uploads</dt>
                    <dd>{counts.failed}</dd>
                    <dt>Dropped (backlog)</dt>
                    <dd>{counts.dropped}</dd>
                    <dt>Facts remembered</dt>
                    <dd>{facts.length}</dd>
                  </dl>
                </div>
              </>
            )}

            {sheet === "privacy" && (
              <>
                <h2 className="ov-title">Privacy</h2>
                <div className={`ov-shield-card ${protectedOk ? "is-safe" : "is-risk"}`}>
                  <div className="ov-shield-head">
                    <Icon name={protectedOk ? "shield" : "shieldOff"} />
                    <span>{protectedOk ? "Hidden from screen sharing" : protection === "off" ? "Visible to screen sharing" : "Checking screen-share protection…"}</span>
                  </div>
                  <div className="ov-shield-text">
                    {protectedOk
                      ? "You can see this panel, but it does not appear in Zoom, Meet, Teams, OBS or anything that records the screen."
                      : protection === "off"
                      ? "This window is not excluded from screen capture, so other people on a shared screen can see it. Start it with launch-jarvis-overlay.bat to hide it."
                      : "Reading the Windows capture setting for this window."}
                  </div>
                  {protectDetail && <div className="ov-shield-detail">{protectDetail}</div>}
                </div>

                <div className="ov-label">Right now</div>
                <div className="ov-group">
                  <div className="ov-row-line">
                    <span className="ov-ear-dot" data-live={listening && !muted ? "1" : "0"} />
                    <span className="ov-row-strong">
                      {muted ? "Muted — nothing is captured" : listening ? "Capturing call audio" : "Not capturing anything"}
                    </span>
                  </div>
                </div>
                <div className="ov-hint">
                  Only speech is uploaded. Call audio goes to Groq Whisper for transcription, and questions go to the answer model. This panel stores nothing on disk.
                </div>

                <div className="ov-label">Controls</div>
                <div className="ov-group">
                  <button type="button" className="ov-list-btn" onClick={toggleMute} disabled={!listening}>
                    {muted ? "Unmute" : "Mute while listening"}
                  </button>
                  <button type="button" className="ov-list-btn" onClick={clearPane} disabled={!exchanges.length && !question}>
                    Clear answers on screen
                  </button>
                  <button type="button" className="ov-list-btn ov-list-btn-quiet" onClick={clearHistory}>
                    Forget everything — transcript, facts and summary
                  </button>
                </div>
              </>
            )}

            {sheet === "keys" && (
              <>
                <h2 className="ov-title">Keyboard</h2>
                <p className="ov-lead">These work while the call app has focus. You never need them: every action has a button, and typing asks a question.</p>

                <div className="ov-label">From any app</div>
                <div className="ov-group ov-keys">
                  {SHORTCUTS.filter((s) => s.shell).map((s) => (
                    <div key={s.id} className="ov-key-row">
                      <span className="ov-key-combo">{s.shell}</span>
                      <span className="ov-key-text">
                        <span className="ov-key-label">{s.label}</span>
                        <span className="ov-key-detail">{s.detail}</span>
                      </span>
                    </div>
                  ))}
                </div>

                <div className="ov-label">Inside the panel</div>
                <div className="ov-group ov-keys">
                  {SHORTCUTS.filter((s) => s.shell && s.inPage).map((s) => (
                    <div key={s.id} className="ov-key-row">
                      <span className="ov-key-combo">{s.inPage}</span>
                      <span className="ov-key-text">
                        <span className="ov-key-label">{s.label}</span>
                      </span>
                    </div>
                  ))}
                  <div className="ov-key-row">
                    <span className="ov-key-combo">Alt 1 … 7</span>
                    <span className="ov-key-text">
                      <span className="ov-key-label">Pick a mode</span>
                    </span>
                  </div>
                </div>
                <div className="ov-hint">Esc hides the panel. Ctrl+Shift+H brings it back.</div>
              </>
            )}
          </div>
        </div>
      )}

      {/* ── Answer stage ─────────────────────────────────────────────────── */}
      <main className="ov-main" ref={answerRef}>
        {current ? (
          <div className="ov-answer-wrap">
            <div className="ov-q-row">
              <span className="ov-q-label">{sourceLabel}</span>
              {current.topic && <span className="ov-q-topic">· {current.topic}</span>}
              <span className="ov-q-spacer" />
              {current.confidence && !busy && (
                <span
                  className={`ov-chip ov-chip-${current.confidence}`}
                  title={current.missing?.length ? `Not known: ${current.missing.join("; ")}` : "How sure the model is about this answer"}
                >
                  {current.confidence === "high" ? "Confident" : current.confidence === "medium" ? "Fairly sure" : "Check this"}
                </span>
              )}
            </div>
            <h2 className="ov-question">{current.question}</h2>

            {current.answer ? (
              <AnswerBody
                text={current.answer}
                id={current.id}
                streaming={liveId === current.id}
                copied={copied}
                onCopy={copyText}
              />
            ) : (
              <div className="ov-thinking">
                <span className="ov-thinking-dots">
                  <i />
                  <i />
                  <i />
                </span>
                <span>{busy ? "Writing an answer…" : "No answer yet"}</span>
              </div>
            )}

            {current.partial && <div className="ov-partial-note">This answer was cut off before it finished.</div>}

            {!busy && current.answer && (
              <div className="ov-answer-actions">
                <button type="button" className="ov-link-btn" onClick={() => deepen(current)} title="Get the long version with reasoning and an example">
                  <Icon name="spark" />
                  Go deeper
                </button>
                <button type="button" className="ov-link-btn" onClick={repeatLast} title="Answer the same question again in one line">
                  Shorter
                </button>
                <button type="button" className="ov-link-btn" onClick={() => void copyText("all", current.answer)} title="Copy the whole answer">
                  <Icon name={copied === "all" ? "check" : "copy"} />
                  {copied === "all" ? "Copied" : "Copy"}
                </button>
                <span className="ov-meta" title="Mode, length and time to the first word">
                  {title(currentMode)} · {title(currentDensity)}
                  {latency ? ` · ${latency.ms} ms` : ""}
                </span>
              </div>
            )}

            {stale.length > 0 && (
              <div className="ov-earlier">
                <div className="ov-label">Earlier in this conversation</div>
                <div className="ov-group ov-earlier-group">
                  {stale.map((ex) => {
                    const open = !!openStale[ex.id];
                    return (
                      <div key={ex.id} className="ov-earlier-item">
                        <button
                          type="button"
                          className="ov-earlier-head"
                          onClick={() => setOpenStale((m) => ({ ...m, [ex.id]: !m[ex.id] }))}
                          aria-expanded={open}
                        >
                          <span className="ov-earlier-q">{ex.question}</span>
                          {ex.partial && <span className="ov-tag">Cut off</span>}
                          {ex.repeated && <span className="ov-tag">Repeat</span>}
                          <span className="ov-earlier-chev">
                            <Icon name="chevron" />
                          </span>
                        </button>
                        {open && (
                          <div className="ov-earlier-body">
                            <AnswerBody text={ex.answer} id={ex.id} streaming={false} copied={copied} onCopy={copyText} />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="ov-empty">
            <div className="ov-empty-mark">
              <Icon name="wave" />
            </div>
            <h2 className="ov-empty-title">
              {busy ? "Working on it…" : listening ? "Listening to the call" : "Ready when the conversation starts"}
            </h2>
            <p className="ov-empty-text">
              {listening
                ? muted
                  ? "Muted. Nothing is being heard until you unmute."
                  : "A question aimed at you is answered here. Other useful moments wait as suggestions above the ask box."
                : "Start listening to follow the call. Questions get answered right here. You can also type a question below."}
            </p>
            {!listening && (
              <div className="ov-empty-steps">
                <span><b>1</b> Start listening</span>
                <span><b>2</b> Play the call as usual</span>
                <span><b>3</b> Read the answer here</span>
              </div>
            )}
            {(topic || facts.length > 0 || context.trim()) && (
              <div className="ov-empty-known">
                <div className="ov-empty-known-title">Already knows</div>
                {topic && <div className="ov-empty-known-row"><span>Topic</span><b>{topic}</b></div>}
                {facts.length > 0 && (
                  <div className="ov-empty-known-row">
                    <span>Facts</span>
                    <b>{facts.slice(-2).join(" · ")}</b>
                  </div>
                )}
                {context.trim() && (
                  <div className="ov-empty-known-row">
                    <span>Notes</span>
                    <b>{context.trim().slice(0, 80)}{context.trim().length > 80 ? "…" : ""}</b>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </main>

      {/* ── Prepared suggestions ─────────────────────────────────────────── */}
      {activePrep.length > 0 && (
        <div className={`ov-prep ${NO_DRAG}`}>
          <span className="ov-prep-label">Prepared</span>
          <div className="ov-prep-list">
            {activePrep.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => showPrep(p)}
                title={`${p.reason} — click to show the answer${p.status === "loading" ? " (still being written)" : ""}`}
                className={`ov-prep-chip ${p.status === "ready" ? "is-ready" : ""}`}
              >
                <span className="ov-prep-kind">{title(TRIGGER_META[p.kind].label)}</span>
                <span className="ov-prep-text">{p.text.replace(/^Explain "?|"? in this context$/g, "") || p.text}</span>
                <span className="ov-prep-act">{p.status === "ready" ? "Show" : "…"}</span>
              </button>
            ))}
          </div>
          <button type="button" className="ov-icon-btn ov-icon-btn-sm" onClick={() => setPrep([])} title="Dismiss suggestions" aria-label="Dismiss suggestions">
            <Icon name="x" />
          </button>
        </div>
      )}

      {/* ── Live caption line ────────────────────────────────────────────── */}
      <div className={`ov-caption ${NO_DRAG}`}>
        {lastTurn ? (
          <>
            <span className={`ov-caption-who ${lastTurn.role === "you" ? "is-you" : "is-them"}`}>
              {lastTurn.via === "typed" ? "You" : lastTurn.role === "you" ? speakerLabel(lastTurn.via ?? "mic") : "Call"}
            </span>
            <span className="ov-caption-text">{lastTurn.text}</span>
          </>
        ) : (
          <span className="ov-caption-idle">
            {listening ? (muted ? "Muted — nothing is being captured" : "Listening… what is said appears here") : "Live transcript will appear here once you start listening"}
          </span>
        )}
        {turns.length > 0 && (
          <button type="button" className="ov-caption-more" onClick={() => setSheet("context")} title="See the full transcript in Context">
            All
          </button>
        )}
      </div>

      {/* ── Composer ─────────────────────────────────────────────────────── */}
      <footer className={`ov-foot ${NO_DRAG}`}>
        <div className="ov-bar">
          <button
            type="button"
            className={`ov-btn ov-btn-listen ${listening ? "is-live" : "ov-btn-primary"}`}
            onClick={toggleListen}
            title={listening ? "Stop listening (Ctrl+Shift+L)" : "Follow the call — hears the call audio, plus your mic if you have one (Ctrl+Shift+L)"}
          >
            {listening ? (
              <>
                <span className="ov-stop-square" />
                Stop
              </>
            ) : (
              <>
                <Icon name="wave" />
                <span className="ov-listen-long">Start listening</span>
                <span className="ov-listen-short">Listen</span>
              </>
            )}
          </button>

          {listening && (
            <button
              type="button"
              className={`ov-icon-btn ov-mute-btn ${muted ? "is-danger" : ""}`}
              onClick={toggleMute}
              title={muted ? "Unmute (Ctrl+Shift+M)" : "Mute — nothing is captured while muted (Ctrl+Shift+M)"}
              aria-label={muted ? "Unmute" : "Mute"}
              aria-pressed={muted}
            >
              <Icon name="mic" />
            </button>
          )}

          <form
            ref={form}
            className="ov-ask"
            onSubmit={(e) => {
              e.preventDefault();
              submitQuestion(question);
            }}
          >
            <input
              ref={questionInput}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask anything…"
              className="ov-input"
              aria-label="Ask Jarvis a question"
              autoFocus
            />
            <button
              type="submit"
              className="ov-send"
              disabled={!question.trim() || busy}
              title="Send (Enter, or Ctrl+Shift+Space from any app)"
              aria-label="Send question"
            >
              <Icon name="send" />
            </button>
          </form>
        </div>

        <div className="ov-subbar">
          <span className="ov-status" title={status}>
            {status}
          </span>
          <span className="ov-subactions">
            <button
              type="button"
              className="ov-text-btn"
              onClick={() => void summarize()}
              disabled={busy || (!turns.length && !exchanges.length)}
              title="What was decided, who owns what, and what is still open"
            >
              Summary
            </button>
            <button
              type="button"
              className="ov-text-btn"
              onClick={clearPane}
              disabled={!exchanges.length && !question}
              title="Clear the answers on screen. The transcript and memory stay."
            >
              Clear
            </button>
          </span>
        </div>
      </footer>

      {/* ── Resize handles (shell only) ─────────────────────────────────── */}
      {inShell &&
        RESIZE_HANDLES.map((h) => (
          <div
            key={h.dir}
            onPointerDown={(e) => startResize(e, h.dir)}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onDoubleClick={resetSize}
            title={`${h.label} — double-click for the default size`}
            aria-label={h.label}
            className={`ov-rz ${h.className} ${h.cursor} ${NO_DRAG} ${resizing === h.dir ? "is-resizing" : ""}`}
          >
            {h.dir === "se" && (
              <svg viewBox="0 0 10 10" className="ov-rz-grip" aria-hidden>
                <path d="M9 1 L1 9 M9 5 L5 9" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" fill="none" />
              </svg>
            )}
          </div>
        ))}
    </div>
  );
}

/** Live audio meter. Driven straight to the DOM (never through React state). */
function Meter({
  barRef,
  dotRef,
}: {
  barRef: React.RefObject<HTMLSpanElement | null>;
  dotRef: React.RefObject<HTMLSpanElement | null>;
}) {
  return (
    <span className="ov-meter">
      <span className="ov-meter-dot" ref={dotRef} data-live="0" />
      <span className="ov-meter-track">
        <span className="ov-meter-fill" ref={barRef} />
      </span>
    </span>
  );
}

/** Prose and code blocks, shared by the live answer and the earlier answers. */
function AnswerBody({
  text,
  id,
  streaming,
  copied,
  onCopy,
}: {
  text: string;
  id: string;
  streaming: boolean;
  copied: string | null;
  onCopy: (key: string, text: string) => void;
}) {
  const segments = splitFences(text);
  return (
    <div className="ov-answer">
      {segments.map((seg, i) =>
        seg.kind === "code" ? (
          <div key={i} className="ov-code">
            <div className="ov-code-head">
              <span>{seg.lang ? seg.lang.toUpperCase() : "CODE"}</span>
              <button
                type="button"
                className="ov-link-btn ov-link-btn-sm"
                onClick={() => onCopy(`${id}-code-${i}`, seg.content)}
                title="Copy this code block"
              >
                {copied === `${id}-code-${i}` ? "Copied" : "Copy"}
              </button>
            </div>
            <pre>
              <code>{seg.content}</code>
            </pre>
          </div>
        ) : (
          <p key={i}>
            {seg.content}
            {streaming && i === segments.length - 1 && <span className="ov-caret" />}
          </p>
        )
      )}
    </div>
  );
}

/* ── Styles ──────────────────────────────────────────────────────────────── */
/* Apple-style: system font, neutral dark surfaces, hairline separators, one
   blue accent. Quiet hierarchy: large readable answers, small grey metadata. */

const OVERLAY_CSS = `
.ov-root{
  --bg:#0b0b0d;
  --surface:#1c1c1e;
  --surface-2:#2c2c2e;
  --line:rgba(255,255,255,.11);
  --line-2:rgba(255,255,255,.18);
  --text:#F5F5F7;
  --sub:#A1A1A6;
  --faint:#6E6E73;
  --blue:#0A84FF;
  --blue-text:#409CFF;
  --blue-soft:rgba(10,132,255,.16);
  position:relative;
  height:100vh;
  width:100vw;
  display:flex;
  flex-direction:column;
  overflow:hidden;
  background:var(--bg);
  color:var(--text);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI Variable Text","Segoe UI",system-ui,"Helvetica Neue",Arial,sans-serif;
  font-size:14px;
  line-height:1.45;
  font-weight:400;
  letter-spacing:-.006em;
  -webkit-font-smoothing:antialiased;
  text-align:left;
}
.ov-root *{box-sizing:border-box}
.ov-root button{font-family:inherit;cursor:pointer;font-weight:inherit;letter-spacing:inherit}
.ov-root button:disabled{opacity:.32;cursor:default}
.ov-root button:focus-visible,.ov-root input:focus-visible,.ov-root textarea:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
.ov-root .ov-input:focus-visible,.ov-root .ov-opacity input:focus-visible{outline:none}
.ov-root .ov-seg button:focus-visible,.ov-root .ov-tab:focus-visible{outline-offset:-2px}
.ov-drag{-webkit-app-region:drag}
.ov-nodrag{-webkit-app-region:no-drag}
.ov-ic{width:16px;height:16px;flex:none;display:block}

/* Toolbar */
.ov-head{display:flex;align-items:center;gap:8px;padding:0 12px 0 16px;height:52px;flex:none;border-bottom:.5px solid var(--line);background:rgba(22,22,24,.82);backdrop-filter:blur(20px) saturate(180%);user-select:none;min-width:0}
.ov-brand{display:flex;align-items:center;gap:7px;min-width:0;flex:1}
.ov-state{display:inline-flex;align-items:center;justify-content:center;width:8px;height:8px;flex:none}
.ov-state .ov-dot{width:7px;height:7px;border-radius:50%;background:var(--faint);flex:none}
.ov-state-accent .ov-dot{background:var(--blue);box-shadow:0 0 0 3px var(--blue-soft);animation:ov-pulse 1.6s ease-in-out infinite}
.ov-wordmark{font-size:17px;font-weight:600;letter-spacing:-.02em;line-height:1;color:var(--text);flex:none;white-space:nowrap}
.ov-state-text{font-size:12px;font-weight:400;color:var(--sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1}
.ov-head-right{display:flex;align-items:center;gap:2px;flex:none}
.ov-badge{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:28px;padding:0 10px;border-radius:999px;border:none;background:rgba(255,255,255,.07);font-size:11.5px;font-weight:500;letter-spacing:-.005em;color:var(--sub);white-space:nowrap;line-height:1;transition:background .12s,color .12s}
.ov-badge .ov-ic{width:13px;height:13px}
.ov-badge:hover{background:rgba(255,255,255,.12);color:var(--text)}
.ov-badge-safe{color:var(--blue-text);background:var(--blue-soft)}
.ov-badge-safe:hover{background:rgba(10,132,255,.24);color:var(--blue-text)}
.ov-badge-risk{color:var(--text);background:rgba(255,255,255,.12)}
.ov-badge-text{overflow:hidden;text-overflow:ellipsis}
.ov-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;flex:none;border-radius:999px;border:none;background:transparent;color:var(--sub);padding:0;transition:background .12s,color .12s}
.ov-icon-btn:hover{background:rgba(255,255,255,.1);color:var(--text)}
.ov-icon-btn.is-active{background:rgba(255,255,255,.12);color:var(--text)}
.ov-icon-btn.is-danger{color:var(--blue-text);background:var(--blue-soft)}
.ov-icon-btn-sm{width:24px;height:24px}
.ov-icon-btn-sm .ov-ic{width:12px;height:12px}
.ov-mute-btn{width:38px;height:38px;background:rgba(255,255,255,.07);color:var(--text)}
.ov-mute-btn:hover{background:rgba(255,255,255,.13)}

/* Context bar */
.ov-ctxbar{display:flex;align-items:center;gap:6px;padding:10px 16px 0;flex:none;min-width:0}
.ov-ctx-btn{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 10px;border-radius:999px;border:none;background:rgba(255,255,255,.055);font-size:12px;font-weight:500;color:var(--sub);white-space:nowrap;line-height:1;min-width:0;transition:background .12s,color .12s}
.ov-ctx-btn:hover{background:rgba(255,255,255,.1);color:var(--text)}
.ov-ctx-btn:first-child{flex:0 1 auto}
.ov-ctx-btn:last-child{flex:0 1 auto;margin-left:auto}
.ov-ctx-key{color:var(--faint);font-weight:400}
.ov-ctx-val{overflow:hidden;text-overflow:ellipsis;min-width:0}
.ov-ctx-btn .ov-ic{width:11px;height:11px;color:var(--faint)}

/* Answer stage */
.ov-main{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:12px 16px 12px;display:flex;flex-direction:column}
.ov-main::-webkit-scrollbar,.ov-drawer-body::-webkit-scrollbar,.ov-transcript-mini::-webkit-scrollbar{width:6px;height:6px}
.ov-main::-webkit-scrollbar-thumb,.ov-drawer-body::-webkit-scrollbar-thumb,.ov-transcript-mini::-webkit-scrollbar-thumb{background:rgba(255,255,255,.16);border-radius:99px}
.ov-answer-wrap{display:flex;flex-direction:column;gap:8px;padding:16px 18px 14px;border-radius:18px;border:.5px solid var(--line);background:rgba(28,28,30,.78);box-shadow:0 1px 0 rgba(255,255,255,.04) inset,0 12px 32px rgba(0,0,0,.32);backdrop-filter:blur(20px) saturate(160%)}
.ov-q-row{display:flex;align-items:center;gap:6px;min-height:18px;min-width:0}
.ov-q-label{font-size:11.5px;font-weight:500;color:var(--faint);line-height:1;white-space:nowrap}
.ov-q-topic{font-size:11.5px;color:var(--faint);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;line-height:1}
.ov-q-spacer{flex:1;min-width:4px}
.ov-chip{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;border:none;background:rgba(255,255,255,.08);font-size:10.5px;font-weight:500;color:var(--sub);white-space:nowrap;line-height:1;flex:none}
.ov-chip-high{color:var(--blue-text);background:var(--blue-soft)}
.ov-chip-medium{color:var(--sub);background:rgba(255,255,255,.08)}
.ov-chip-low{color:var(--text);background:rgba(255,255,255,.1)}
.ov-question{margin:0;font-size:15px;font-weight:500;line-height:1.35;color:var(--sub);letter-spacing:-.01em}
.ov-answer{display:flex;flex-direction:column;gap:10px;margin-top:4px}
.ov-answer p{margin:0;font-size:18px;font-weight:400;line-height:1.46;color:var(--text);white-space:pre-wrap;word-break:break-word;letter-spacing:-.012em}
.ov-caret{display:inline-block;width:2px;height:19px;margin-left:3px;vertical-align:-3px;background:var(--blue);border-radius:1px;animation:ov-blink 1s steps(2) infinite}
.ov-code{border:.5px solid var(--line);border-radius:12px;background:#000;overflow:hidden}
.ov-code-head{display:flex;align-items:center;justify-content:space-between;height:30px;padding:0 6px 0 12px;border-bottom:.5px solid var(--line);font-size:11px;font-weight:500;color:var(--faint)}
.ov-code pre{margin:0;padding:11px 13px;overflow-x:auto;font-family:ui-monospace,"SF Mono",Menlo,Consolas,monospace;font-size:12.5px;line-height:1.55;color:#E8E8ED;letter-spacing:0}
.ov-thinking{display:flex;align-items:center;gap:9px;color:var(--sub);font-size:14px;padding:8px 0}
.ov-thinking-dots{display:inline-flex;align-items:center;gap:4px}
.ov-thinking-dots i{width:5px;height:5px;border-radius:50%;background:var(--sub);animation:ov-pulse 1.1s ease-in-out infinite}
.ov-thinking-dots i:nth-child(2){animation-delay:.15s}
.ov-thinking-dots i:nth-child(3){animation-delay:.3s}
.ov-partial-note{font-size:12px;color:var(--sub);margin-top:2px}
.ov-answer-actions{display:flex;align-items:center;gap:2px;flex-wrap:wrap;margin-top:6px;padding-top:10px;border-top:.5px solid var(--line)}
.ov-link-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:28px;background:transparent;border:none;padding:0 8px;border-radius:7px;font-size:13px;font-weight:500;color:var(--blue-text);transition:background .12s;white-space:nowrap;line-height:1}
.ov-link-btn .ov-ic{width:13px;height:13px}
.ov-link-btn:hover:not(:disabled){background:var(--blue-soft)}
.ov-link-btn-sm{font-size:12px;height:22px;padding:0 6px}
.ov-meta{margin-left:auto;font-size:11.5px;color:var(--faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;font-variant-numeric:tabular-nums}
.ov-earlier{margin-top:16px;display:flex;flex-direction:column}
.ov-label{font-size:12px;font-weight:500;color:var(--sub);line-height:1.3;margin:16px 0 7px}
.ov-earlier .ov-label{color:var(--faint);margin-top:0}
.ov-group{border-radius:12px;border:.5px solid var(--line);background:rgba(28,28,30,.72);overflow:hidden}
.ov-earlier-item + .ov-earlier-item{border-top:.5px solid var(--line)}
.ov-earlier-head{display:flex;align-items:center;gap:7px;width:100%;height:42px;padding:0 8px 0 13px;background:none;border:none;color:var(--sub);text-align:left}
.ov-earlier-head:hover{background:rgba(255,255,255,.05)}
.ov-earlier-q{flex:1;min-width:0;font-size:13.5px;font-weight:400;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ov-earlier-chev{color:var(--faint);display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;transition:transform .18s ease}
.ov-earlier-head[aria-expanded="true"] .ov-earlier-chev{transform:rotate(180deg)}
.ov-earlier-chev .ov-ic{width:13px;height:13px}
.ov-earlier-body{padding:2px 13px 13px;border-top:.5px solid var(--line)}
.ov-earlier-body .ov-answer p{font-size:14.5px;line-height:1.48;color:#DEDEE3}
.ov-tag{display:inline-flex;align-items:center;height:19px;padding:0 7px;border-radius:999px;border:none;background:rgba(255,255,255,.09);font-size:10.5px;font-weight:500;color:var(--sub);white-space:nowrap;line-height:1}

/* Empty state */
.ov-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:10px;padding:20px 24px;border-radius:18px;border:.5px solid var(--line);background:rgba(28,28,30,.6);backdrop-filter:blur(20px)}
.ov-empty-mark{width:52px;height:52px;border-radius:15px;display:grid;place-items:center;background:var(--blue-soft);color:var(--blue-text);margin-bottom:2px}
.ov-empty-mark .ov-ic{width:24px;height:24px}
.ov-empty-title{margin:0;font-size:24px;font-weight:600;line-height:1.2;letter-spacing:-.025em;color:var(--text);max-width:320px}
.ov-empty-text{margin:0;font-size:14px;line-height:1.45;color:var(--sub);max-width:300px}
.ov-empty-steps{display:flex;flex-wrap:wrap;justify-content:center;gap:6px;margin-top:6px}
.ov-empty-steps span{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px 0 5px;border-radius:999px;background:rgba(255,255,255,.06);font-size:12px;color:var(--sub);white-space:nowrap;line-height:1}
.ov-empty-steps b{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:50%;background:rgba(255,255,255,.1);color:var(--text);font-size:10.5px;font-weight:600;line-height:1}
.ov-empty-known{width:100%;max-width:320px;margin-top:8px;padding:10px 12px;border-radius:12px;background:rgba(255,255,255,.045);border:.5px solid var(--line);text-align:left}
.ov-empty-known-title{font-size:11px;font-weight:500;color:var(--faint);margin-bottom:5px}
.ov-empty-known-row{display:flex;gap:8px;font-size:12.5px;line-height:1.4;padding:2px 0}
.ov-empty-known-row span{flex:none;width:44px;color:var(--faint)}
.ov-empty-known-row b{font-weight:500;color:var(--text);min-width:0;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}

/* Prepared chips */
.ov-prep{display:flex;align-items:center;gap:8px;padding:0 16px 8px;flex:none;min-width:0}
.ov-prep-label{font-size:11.5px;font-weight:500;color:var(--faint);flex:none;line-height:1}
.ov-prep-list{display:flex;gap:6px;overflow-x:auto;min-width:0;flex:1;scrollbar-width:none;padding:1px 0}
.ov-prep-list::-webkit-scrollbar{display:none}
.ov-prep-chip{display:inline-flex;align-items:center;gap:6px;flex:none;max-width:260px;height:30px;padding:0 10px;border-radius:999px;border:none;background:rgba(255,255,255,.07);font-size:12.5px;font-weight:400;color:var(--sub);text-align:left;line-height:1}
.ov-prep-chip:hover{background:rgba(255,255,255,.12);color:var(--text)}
.ov-prep-chip.is-ready{background:var(--blue-soft);color:var(--text)}
.ov-prep-kind{font-size:11px;color:var(--faint);flex:none}
.ov-prep-chip.is-ready .ov-prep-kind{color:var(--blue-text)}
.ov-prep-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.ov-prep-act{font-size:11.5px;font-weight:600;color:var(--blue-text);flex:none}

/* Live caption line */
.ov-caption{display:flex;align-items:center;gap:8px;padding:0 16px;flex:none;height:34px;border-top:.5px solid var(--line);background:rgba(22,22,24,.55);overflow:hidden;min-width:0}
.ov-caption-who{font-size:11.5px;font-weight:600;flex:none;line-height:1;white-space:nowrap}
.ov-caption-who.is-you{color:var(--blue-text)}
.ov-caption-who.is-them{color:var(--sub)}
.ov-caption-text{font-size:12.5px;color:var(--sub);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
.ov-caption-idle{font-size:12.5px;color:var(--faint);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
.ov-caption-more{display:inline-flex;align-items:center;justify-content:center;height:22px;background:transparent;border:none;padding:0 4px;font-size:12px;font-weight:500;color:var(--blue-text);flex:none}
.ov-caption-more:hover{color:var(--text)}

/* Composer */
.ov-foot{flex:none;padding:10px 16px 10px;border-top:.5px solid var(--line);background:rgba(22,22,24,.82);backdrop-filter:blur(20px) saturate(180%);display:flex;flex-direction:column;gap:7px}
.ov-bar{display:flex;align-items:center;gap:7px;min-width:0}
.ov-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:38px;padding:0 14px;border-radius:11px;border:none;background:rgba(255,255,255,.08);font-size:13.5px;font-weight:500;line-height:1;color:var(--text);white-space:nowrap;transition:background .12s,filter .12s;flex:none}
.ov-btn:hover{background:rgba(255,255,255,.13)}
.ov-btn .ov-ic{width:15px;height:15px}
.ov-btn-primary{background:var(--blue);color:#FFFFFF}
.ov-btn-primary:hover{background:#2A95FF}
.ov-btn-listen.is-live{background:var(--blue-soft);color:var(--blue-text)}
.ov-btn-listen.is-live:hover{background:rgba(10,132,255,.26)}
.ov-stop-square{width:8px;height:8px;border-radius:2px;background:var(--blue-text);flex:none}
.ov-listen-short{display:none}
.ov-ask{display:flex;align-items:center;gap:5px;flex:1;min-width:0;height:38px;padding:0 4px 0 13px;border-radius:11px;border:.5px solid var(--line);background:rgba(255,255,255,.06);transition:border-color .12s,background .12s,box-shadow .12s}
.ov-ask:focus-within{border-color:rgba(10,132,255,.7);background:rgba(255,255,255,.08);box-shadow:0 0 0 3px rgba(10,132,255,.18)}
.ov-input{flex:1;min-width:0;height:100%;background:transparent;border:none;outline:none;color:var(--text);font-family:inherit;font-size:14px;font-weight:400;letter-spacing:-.006em}
.ov-input::placeholder{color:var(--faint)}
.ov-send{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;flex:none;border-radius:999px;border:none;background:var(--blue);color:#FFFFFF;padding:0;transition:background .12s,opacity .12s}
.ov-send:hover:not(:disabled){background:#2A95FF}
.ov-send .ov-ic{width:15px;height:15px}
.ov-subbar{display:flex;align-items:center;gap:8px;min-width:0;height:22px}
.ov-status{flex:1;min-width:0;font-size:12px;color:var(--faint);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ov-subactions{display:inline-flex;align-items:center;gap:12px;flex:none}
.ov-text-btn{display:inline-flex;align-items:center;height:22px;background:transparent;border:none;padding:0;font-size:13px;font-weight:500;color:var(--blue-text);line-height:1;white-space:nowrap}
.ov-text-btn:hover:not(:disabled){color:var(--text)}

/* Settings drawer */
.ov-drawer{position:absolute;top:52px;left:0;right:0;bottom:0;z-index:30;background:var(--bg);display:flex;flex-direction:column;animation:ov-fade .16s ease-out}
.ov-tabs-wrap{flex:none;padding:12px 16px 4px;background:var(--bg)}
.ov-tabs{display:flex;align-items:center;gap:2px;height:34px;padding:2px;border-radius:10px;background:var(--surface);overflow-x:auto;scrollbar-width:none}
.ov-tabs::-webkit-scrollbar{display:none}
.ov-tab{flex:1;display:inline-flex;align-items:center;justify-content:center;height:30px;background:none;border:none;border-radius:8px;padding:0 8px;font-size:12.5px;font-weight:500;color:var(--sub);white-space:nowrap;line-height:1;transition:background .12s,color .12s}
.ov-tab:hover{color:var(--text)}
.ov-tab.is-active{background:#48484A;color:var(--text);font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.35)}
.ov-drawer-body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:8px 16px 24px}
.ov-title{margin:6px 0 2px;font-size:22px;font-weight:700;letter-spacing:-.022em;line-height:1.2;color:var(--text)}
.ov-lead{margin:0 0 4px;font-size:13px;line-height:1.45;color:var(--sub)}
.ov-hint{margin:7px 2px 0;font-size:12px;line-height:1.4;color:var(--faint)}
.ov-mode-list{display:flex;flex-direction:column}
.ov-mode{display:flex;align-items:center;gap:10px;width:100%;min-height:54px;padding:9px 12px 9px 14px;border:none;background:transparent;text-align:left;transition:background .12s}
.ov-mode:hover{background:rgba(255,255,255,.05)}
.ov-mode + .ov-mode{border-top:.5px solid var(--line)}
.ov-mode.is-active{background:rgba(10,132,255,.09)}
.ov-mode-main{display:flex;flex-direction:column;justify-content:center;gap:2px;min-width:0;flex:1}
.ov-mode-name{font-size:15px;font-weight:500;color:var(--text);line-height:1.25;letter-spacing:-.01em}
.ov-mode.is-active .ov-mode-name{color:var(--text)}
.ov-mode-desc{font-size:12.5px;color:var(--sub);line-height:1.3}
.ov-mode-side{color:var(--blue-text);display:inline-flex;align-items:center;justify-content:center;flex:none;width:22px;height:22px}
.ov-mode-side .ov-ic{width:15px;height:15px}
.ov-kbd{display:inline-flex;align-items:center;justify-content:center;height:20px;font-size:10.5px;color:var(--faint);border:.5px solid var(--line);border-radius:6px;padding:0 5px;white-space:nowrap;line-height:1}
.ov-seg{display:flex;align-items:center;gap:2px;padding:2px;border-radius:10px;background:var(--surface);border:none}
.ov-seg button{flex:1;display:inline-flex;align-items:center;justify-content:center;height:30px;padding:0 8px;border-radius:8px;border:none;background:transparent;font-size:12.5px;font-weight:500;color:var(--sub);white-space:nowrap;line-height:1;transition:background .12s,color .12s}
.ov-seg button:hover{color:var(--text)}
.ov-seg button.is-active{background:#48484A;color:var(--text);font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.35)}
.ov-seg-sm button{height:26px;padding:0 7px;font-size:11.5px}
.ov-textarea{width:100%;height:108px;resize:vertical;min-height:64px;border-radius:12px;border:.5px solid var(--line);background:var(--surface);padding:10px 12px;color:var(--text);font-family:inherit;font-size:13.5px;line-height:1.45;letter-spacing:-.005em}
.ov-textarea::placeholder{color:var(--faint)}
.ov-row{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:10px 13px;min-height:42px}
.ov-row + .ov-row{border-top:.5px solid var(--line)}
.ov-row-col{flex-direction:column;gap:4px;align-items:stretch}
.ov-row-key{font-size:13px;color:var(--sub);flex:none;line-height:1.35}
.ov-row-val{font-size:13px;color:var(--text);text-align:right;line-height:1.4;min-width:0;word-break:break-word}
.ov-row-col .ov-row-val{text-align:left;font-size:13px}
.ov-pre{white-space:pre-wrap}
.ov-muted{font-size:12.5px;line-height:1.45;color:var(--faint)}
.ov-facts{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px}
.ov-facts li{position:relative;padding-left:12px;font-size:13px;line-height:1.4;color:var(--text)}
.ov-facts li:before{content:"";position:absolute;left:1px;top:6px;width:4px;height:4px;border-radius:50%;background:var(--blue)}
.ov-transcript-mini{max-height:120px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;font-size:12.5px;color:var(--sub);line-height:1.4}
.ov-who-them{color:var(--text);font-weight:600}
.ov-who-you{color:var(--blue-text);font-weight:600}
.ov-ear{display:flex;align-items:center;gap:9px;min-height:44px;padding:0 13px}
.ov-ear + .ov-ear{border-top:.5px solid var(--line)}
.ov-ear-name{font-size:14px;color:var(--text);flex:1;line-height:1}
.ov-ear-off{font-size:12.5px;color:var(--faint);line-height:1}
.ov-ear-dot{width:8px;height:8px;border-radius:50%;background:rgba(255,255,255,.22);flex:none;transition:background .15s,box-shadow .15s}
.ov-ear-dot[data-live="1"]{background:var(--blue);box-shadow:0 0 0 3px var(--blue-soft)}
.ov-meter{display:inline-flex;align-items:center;gap:6px}
.ov-meter-dot{width:6px;height:6px;border-radius:50%;background:rgba(255,255,255,.25);flex:none}
.ov-meter-dot[data-live="1"]{background:var(--blue)}
.ov-meter-track{width:62px;height:4px;border-radius:99px;background:rgba(255,255,255,.14);overflow:hidden;display:block}
.ov-meter-fill{display:block;width:100%;height:100%;border-radius:99px;background:var(--blue);transform:scaleX(0);transform-origin:left center;transition:transform 90ms linear}
.ov-trigger{display:flex;align-items:center;gap:8px;min-height:44px;padding:0 8px 0 13px}
.ov-trigger + .ov-trigger{border-top:.5px solid var(--line)}
.ov-trigger-name{flex:1;font-size:13.5px;color:var(--text);min-width:0;line-height:1.2}
.ov-trigger .ov-seg{flex:none;width:168px;background:#2c2c2e}
.ov-trigger .ov-seg button.is-active{background:#636366}
.ov-opacity{display:flex;align-items:center;gap:10px;min-height:46px;padding:0 13px}
.ov-opacity input{flex:1;accent-color:var(--blue);height:4px;cursor:pointer}
.ov-opacity-val{font-size:13px;color:var(--sub);width:38px;text-align:right;font-variant-numeric:tabular-nums;line-height:1}
.ov-stats{display:grid;grid-template-columns:1fr auto;gap:0 12px;margin:0;padding:4px 13px 4px;font-size:13px}
.ov-stats dt{color:var(--sub);padding:8px 0;line-height:1.3}
.ov-stats dd{margin:0;text-align:right;color:var(--text);padding:8px 0;line-height:1.3;font-variant-numeric:tabular-nums}
.ov-stats dt + dd, .ov-stats dd + dt{border-top:.5px solid var(--line)}
.ov-shield-card{margin-top:10px;padding:14px;border-radius:14px;border:.5px solid var(--line);background:var(--surface)}
.ov-shield-card.is-safe{border-color:rgba(10,132,255,.35);background:var(--blue-soft)}
.ov-shield-head{display:flex;align-items:center;gap:8px;font-size:15px;font-weight:600;letter-spacing:-.01em;line-height:1.3;color:var(--text)}
.ov-shield-head .ov-ic{width:18px;height:18px;color:var(--blue-text)}
.ov-shield-text{margin-top:6px;font-size:13px;line-height:1.45;color:var(--sub)}
.ov-shield-detail{margin-top:6px;font-size:11.5px;line-height:1.4;color:var(--faint)}
.ov-row-line{display:flex;align-items:center;gap:9px;padding:12px 13px}
.ov-row-strong{font-size:14px;font-weight:500;color:var(--text);line-height:1.2}
.ov-list-btn{display:flex;align-items:center;justify-content:flex-start;width:100%;min-height:46px;padding:0 13px;background:transparent;border:none;font-size:15px;font-weight:400;color:var(--blue-text);text-align:left;line-height:1.3;letter-spacing:-.01em}
.ov-list-btn + .ov-list-btn{border-top:.5px solid var(--line)}
.ov-list-btn:hover:not(:disabled){background:rgba(255,255,255,.05)}
.ov-list-btn-quiet{color:var(--text)}
.ov-keys{display:flex;flex-direction:column}
.ov-key-row{display:flex;align-items:flex-start;gap:10px;padding:9px 13px}
.ov-key-row + .ov-key-row{border-top:.5px solid var(--line)}
.ov-key-combo{flex:none;width:124px;font-family:ui-monospace,"SF Mono",Menlo,Consolas,monospace;font-size:11px;color:var(--blue-text);padding-top:1px;line-height:1.45;letter-spacing:0}
.ov-key-text{display:flex;flex-direction:column;gap:2px;min-width:0}
.ov-key-label{font-size:13.5px;line-height:1.3;color:var(--text)}
.ov-key-detail{font-size:12px;line-height:1.4;color:var(--faint)}

/* Resize handles */
.ov-rz{position:fixed;z-index:40;touch-action:none;user-select:none;background:transparent;transition:background .12s}
.ov-rz:hover,.ov-rz.is-resizing{background:rgba(10,132,255,.25)}
.rz-n{top:0;left:12px;right:12px;height:6px}
.rz-s{bottom:0;left:12px;right:12px;height:6px}
.rz-w{left:0;top:12px;bottom:12px;width:6px}
.rz-e{right:0;top:12px;bottom:12px;width:6px}
.rz-nw{top:0;left:0;width:14px;height:14px}
.rz-ne{top:0;right:0;width:14px;height:14px}
.rz-sw{bottom:0;left:0;width:14px;height:14px}
.rz-se{bottom:0;right:0;width:14px;height:14px}
.ov-rz-grip{position:absolute;bottom:3px;right:3px;width:11px;height:11px;color:var(--faint);opacity:.7}

/* Responsive: aligned from 160px wide to full screen */
@media (max-width:440px){
  .ov-head{padding:0 8px 0 13px;gap:6px}
  .ov-ctxbar{padding:8px 13px 0}
  .ov-main{padding:10px 13px}
  .ov-foot{padding:9px 13px 9px}
  .ov-caption,.ov-prep{padding-left:13px;padding-right:13px}
  .ov-tabs-wrap{padding:10px 13px 4px}
  .ov-drawer-body{padding:8px 13px 22px}
  .ov-ctx-btn{padding:0 9px;font-size:11.5px}
}
@media (max-width:390px){
  .ov-head{padding:0 7px 0 11px;gap:4px}
  .ov-wordmark{font-size:16px}
  .ov-state-text{display:none}
  .ov-badge{width:28px;padding:0}
  .ov-badge-text{display:none}
  .ov-btn{padding:0 10px;font-size:12.5px}
  .ov-listen-long{display:none}
  .ov-listen-short{display:inline}
  .ov-ask{padding-left:10px}
  .ov-ctxbar{padding:8px 11px 0;gap:5px}
  .ov-ctx-key{display:none}
  .ov-main{padding:9px 11px}
  .ov-answer-wrap{padding:13px 13px 11px}
  .ov-empty{padding:16px 14px}
  .ov-empty-title{font-size:20px}
  .ov-caption,.ov-prep{padding-left:11px;padding-right:11px}
  .ov-foot{padding:8px 11px 8px}
  .ov-tabs-wrap{padding:10px 11px 4px}
  .ov-drawer-body{padding:8px 11px 22px}
  .ov-trigger{padding:0 6px 0 11px;gap:6px}
  .ov-trigger .ov-seg{width:150px}
  .ov-key-combo{width:104px;font-size:10.5px}
}
@media (max-width:330px){
  .ov-root{font-size:13px}
  .ov-head{padding:0 6px 0 9px}
  .ov-wordmark{font-size:15px}
  .ov-content-hide{display:none}
  .ov-q-topic{display:none}
  .ov-btn{padding:0 9px;gap:5px;font-size:12px}
  .ov-btn-primary .ov-listen-short{display:none}
  .ov-answer p{font-size:16px}
  .ov-question{font-size:14px}
  .ov-answer-wrap{padding:12px 11px 10px;border-radius:15px}
  .ov-empty{padding:12px 10px;gap:8px}
  .ov-empty-title{font-size:18px}
  .ov-empty-text{font-size:13px}
  .ov-empty-steps span{height:26px;font-size:11px;padding-right:8px}
  .ov-ctxbar{padding:7px 9px 0}
  .ov-ctx-btn{padding:0 8px;font-size:11px;height:26px}
  .ov-main{padding:8px 9px}
  .ov-caption,.ov-prep{padding-left:9px;padding-right:9px}
  .ov-foot{padding:8px 9px 7px}
  .ov-subactions{gap:10px}
  .ov-text-btn{font-size:12px}
  .ov-tabs-wrap{padding:9px 9px 4px}
  .ov-drawer-body{padding:8px 9px 20px}
  .ov-title{font-size:20px}
  .ov-trigger{flex-wrap:wrap;gap:4px;padding:7px 8px 7px 11px}
  .ov-trigger + .ov-trigger{border-top:.5px solid var(--line)}
  .ov-trigger-name{flex-basis:100%}
  .ov-trigger .ov-seg{width:100%}
  .ov-mode{padding:8px 9px 8px 11px;gap:7px}
  .ov-key-row{flex-direction:column;gap:3px;padding:8px 11px}
  .ov-key-combo{width:auto;padding-top:0}
  .ov-ear{padding:0 11px}
  .ov-tab{font-size:11.5px;padding:0 5px}
}
@media (max-height:540px){
  .ov-head{height:44px}
  .ov-drawer{top:44px}
  .ov-empty-steps{display:none}
  .ov-empty{padding-top:12px;padding-bottom:12px;gap:7px}
  .ov-empty-mark{width:42px;height:42px;border-radius:12px}
  .ov-empty-title{font-size:20px}
  .ov-caption{height:30px}
  .ov-foot{padding-top:8px;padding-bottom:8px;gap:6px}
}
@media (max-height:400px){
  .ov-caption{display:none}
  .ov-empty-text{display:none}
  .ov-empty-known{display:none}
  .ov-foot{gap:5px}
  .ov-subbar{height:18px}
  .ov-ctxbar{padding-top:6px}
}

@keyframes ov-pulse{0%,100%{opacity:1}50%{opacity:.3}}
@keyframes ov-blink{50%{opacity:0}}
@keyframes ov-fade{from{opacity:0}to{opacity:1}}
`;
