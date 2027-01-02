"use client";

/**
 * JARVIS ORB — the desktop companion with jaw-dropping capabilities:
 *   1. Universal Drag-and-Drop Ingestion Singularity
 *   2. Desktop Screen Reticle & Active App Auto-Pilot
 *   3. Cross-App Magic Clipboard Stash (Multi-Slot Synthesis)
 *   4. Silent Ghost Worker (Background Autonomous Delegator)
 *   5. Circle-to-Act Desktop Teleportation
 */

import { isLikelyHallucination } from "@/lib/overlay/transcript";
import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import {
  SlidersHorizontal,
  Keyboard,
  SendToBack,
  ArrowUp,
  Plus,
  Crosshair,
  Layers,
  Bot,
  CircleDot,
  X,
  Check,
  Copy,
  History,
  Upload,
  Trash2,
  Eye,
  Bug,
  Search,
  Zap,
  FolderOpen,
  AlertTriangle,
  Wifi,
  FileText,
  Paperclip,
  RotateCcw,
} from "lucide-react";
import CommandBar from "@/components/panels/CommandBar";
import "@/components/orb/command.css";
import { needsVoiceReview } from "@/lib/voiceReview";
import {
  detectClip,
  formatAddress,
  formatPhone,
  formatMoney,
  moneyParts,
  splitMoney,
  type ClipAction,
} from "@/lib/agent/clipboardDetect";
import Island, {type IslandData} from "@/components/orb/Island";
import type { Gaze } from "@/components/orb/OrbCore";
import { useJarvisStore, type Message, type StashedClip, type GhostWorker } from "@/store/jarvis.store";

type DevourTarget = {
  title: string;
  pid: number;
  hwnd: string;
  rect: { x: number; y: number; width: number; height: number };
};

type WindowCapture = {
  ok: boolean;
  title?: string;
  dataUrl?: string;
  width?: number;
  height?: number;
  mean?: number;
  stddev?: number;
  blank?: boolean;
  error?: string;
};

type DevourPhase = "idle" | "locked" | "swallow" | "digest";
type DevourDropPayload = { moved: boolean; target: DevourTarget | null };

type UndoTapeItem = {
  id: string;
  kind: string;
  label: string;
  target?: string;
  status: string;
  at: number;
  reversible: boolean;
};

type UndoPlanView = {
  status: string;
  message: string;
  plan: {
    steps: Array<{ id: string; label: string; kind: string; at: number }>;
    skipped: Array<{ id: string; label: string; reason: string }>;
  };
};

/** One icon in the feature burst behind the composer's sparkle button. */
type FeatureChip = {
  key: string;
  title: string;
  icon: React.ReactNode;
  active: boolean;
  activeClass: string;
  idleClass: string;
  badge?: number;
  badgeClass?: string;
  pulse?: boolean;
  run: () => void;
};

declare global {
  interface Window {
    jarvisOrb?: {
      host: "electron";
      listen?(on:boolean):Promise<boolean>;
      speech?(fn:(msg:{kind:string;text?:string;level?:number})=>void):()=>void;
      island?(action:"sync"|"open"|"media",key?:string):Promise<IslandData|{ok:boolean}|null>;
      onCursor(cb: (p: { x: number; y: number; bx: number; by: number; w: number; h: number }) => void): () => void;
      onClipboardChange?(cb: (text: string) => void): () => void;
      getClipboard?(): Promise<string>;
      setIgnore(ignore: boolean): Promise<{ ok: boolean }>;
      dragStart(): Promise<{ ok: boolean }>;
      dragEnd(): Promise<{ ok: boolean; moved: boolean; shellOwned?: boolean }>;
      resize?(size: { width: number; height: number }): Promise<{ ok: boolean }>;
      openExternal?(url: string): void;
      openPath?(filePath: string): Promise<{ ok: boolean; error?: string }>;
      getActiveWindows?(): Promise<string[]>;
      onDevourTarget?(cb: (target: DevourTarget | null) => void): () => void;
      onDevourDrop?(cb: (payload: DevourDropPayload) => void): () => void;
      onDevourCapture?(cb: (payload: { target: DevourTarget; capture: WindowCapture }) => void): () => void;
      windowAt?(point?: { x: number; y: number }): Promise<DevourTarget | null>;
      captureWindow?(title: string): Promise<WindowCapture>;
      devourSupported?(): Promise<boolean>;
      hide(): void;
      quit(): void;
      openApp(): void;
      menu(): void;
      onEmergencyStop?(cb: (payload: { at: number }) => void): () => void;
    };
  }
}

function formatOrbContent(text: string): React.ReactNode {
  if (!text) return "";
  // Keep fenced code as real text (shown in a small code block) so a fixed
  // snippet or answer code is readable in the orb, not just "[code]".
  const codeBlocks: string[] = [];
  const cleaned = text
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, (_m, code: string) => {
      codeBlocks.push(String(code).replace(/\n$/, ""));
      return ` [[code:${codeBlocks.length - 1}]] `;
    })
    .replace(/[*_`#>]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  const linkRegex = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s)]+)/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = linkRegex.exec(cleaned)) !== null) {
    if (match.index > lastIndex) {
      parts.push(cleaned.slice(lastIndex, match.index));
    }
    const label = match[1] || match[3];
    const url = match[2] || match[3];
    parts.push(
      <a
        key={`link-${match.index}`}
        href={url}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (window.jarvisOrb?.openExternal) {
            window.jarvisOrb.openExternal(url);
          } else {
            window.open(url, "_blank", "noopener,noreferrer");
          }
        }}
        className="inline-flex items-center gap-0.5 text-cyan-400 font-semibold underline underline-offset-2 hover:text-cyan-300 cursor-pointer transition-colors"
        title={url}
      >
        {label}
      </a>
    );
    lastIndex = linkRegex.lastIndex;
  }

  if (lastIndex < cleaned.length) {
    parts.push(cleaned.slice(lastIndex));
  }

  if (codeBlocks.length) {
    const expanded: React.ReactNode[] = [];
    parts.forEach((part, idx) => {
      if (typeof part !== "string") {
        expanded.push(part);
        return;
      }
      const re = /\[\[code:(\d+)\]\]/g;
      let last = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(part)) !== null) {
        if (m.index > last) expanded.push(part.slice(last, m.index));
        expanded.push(
          <pre
            key={`code-${idx}-${m.index}`}
            data-orb-code
            style={{
              margin: "4px 0",
              padding: "6px 8px",
              borderRadius: 8,
              background: "rgba(0,0,0,0.45)",
              border: "1px solid rgba(255,255,255,0.08)",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
              fontSize: 9.5,
              lineHeight: 1.45,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              maxHeight: 150,
              overflowY: "auto",
              color: "#d7e6ff",
            }}
          >
            {codeBlocks[Number(m[1])] ?? ""}
          </pre>
        );
        last = re.lastIndex;
      }
      if (last < part.length) expanded.push(part.slice(last));
    });
    return expanded.length > 0 ? expanded : cleaned;
  }

  return parts.length > 0 ? parts : cleaned;
}

type BrowserSuggestion = {
  id: string;
  label: string;
  prompt: string;
  kind: "ask" | "selection" | "cross" | "action";
  action?: string;
};
type BrowserAwareness = {
  attached: boolean;
  tab: { index: number; title: string; url: string; active: boolean; host: string; pageType?: string } | null;
  tabs: Array<{ index: number; title: string; url: string; active: boolean; host: string }>;
  selection: { text: string; source: "" | "page" | "app" };
  suggestions: BrowserSuggestion[];
};
type PageTurn = { question: string; answer: string };
type ActPreview = {
  token: string;
  instruction: string;
  autoRunMs: number;
  plan: {
    summary: string;
    steps: Array<Record<string, unknown>>;
    risk: "low" | "high";
    riskReason: string;
    highlighted: number;
  };
};
const EMPTY_AWARENESS: BrowserAwareness = {
  attached: false,
  tab: null,
  tabs: [],
  selection: { text: "", source: "" },
  suggestions: [],
};
type InsertPayload = {
  text: string;
  original: string;
  hwnd: number;
  appTitle: string;
  pageUrl: string;
  source: "clipboard" | "page" | "app";
};
const PAGE_QUESTION_RE =
  /\b(?:this|current|open) (?:page|tab|site|article|video|website|link)|summar(?:i[sz]e|y) (?:this|the|it)|explain (?:this|the page|it) (?:simply|in simple)|key (?:points|takeaways)|what does (?:this|it|the page) say|tl;?dr|on (?:this|the) page|this video|this article|is this a good deal|check (?:the|this) total|what does this form need\b/i;
const CROSS_TAB_RE =
  /\b(?:all|open|across|every|these|my|both|other) tabs?\b|\bwhich tab\b|\bcompare (?:my |the |all )?(?:open )?(?:tabs|pages)\b/i;
const BROWSER_ACTION_START_RE =
  /^(?:browser[,:\s]+)?(?:click|tap|press|type|fill|select|choose|scroll|go back|open .+ in (?:a )?new tab|switch to tab)\b/i;
const PAGE_FOLLOWUP_RE =
  /^(?:and|but|why|how|what about|more|tell me more|explain|elaborate|the (?:first|second|third|last)|it\b|that\b|those\b|these\b|them\b)/i;
// Tab janitor: group / tidy / listen / find tabs in plain words.
const TAB_JANITOR_RE = new RegExp(
  [
    "\\b(?:group|organi[sz]e|sort|tidy)(?:\\s+up)?\\s+(?:all\\s+)?(?:my\\s+|the\\s+|these\\s+|open\\s+)*(?:\\d+\\s+)?tabs?\\b",
    "\\b(?:show|list)\\s+(?:my\\s+)?tabs?\\s+grouped\\b",
    "\\bclose\\s+(?:all\\s+)?(?:the\\s+|my\\s+)?(?:duplicat(?:e|ed)\\s+tabs?|tabs?\\s+(?:about|with|on|for|mentioning|related\\s+to|named|called|that\\s+mention|that\\s+contain))\\b",
    "\\b(?:close|remove|kill)\\s+(?:all\\s+)?(?:the\\s+|my\\s+)?[^.?!]+?\\s+tabs?\\s*[.?!]?$",
    "\\b(?:which|what)\\s+tab\\b[^?]*\\b(?:playing|sound|audio|music|noise)\\b",
    "\\b(?:find|show|open|take\\s+me\\s+(?:back\\s+)?to|reopen)\\b[^.?!]*\\b(?:tab|page|site|article|video)\\b[^.?!]*\\b(?:ago|yesterday|last\\s+(?:night|morning|evening)|this\\s+(?:morning|afternoon|evening)|just\\s+now)\\b",
    "\\bwhat\\s+(?:was|were)\\s+i\\s+(?:reading|looking\\s+at|viewing|on)\\b[^.?!]*\\b(?:ago|yesterday|last\\s+(?:night|morning|evening)|this\\s+(?:morning|afternoon|evening)|just\\s+now)\\b",
  ].join("|"),
  "i"
);

export default function OrbPage() {
  const state = useJarvisStore((s) => s.state);
  const messages = useJarvisStore((s) => s.messages);
  const clearMessages = useJarvisStore((s) => s.clearMessages);
  const streamingMessage = useJarvisStore((s) => s.streamingMessage);

  const handleClearConvo = () => {
    clearMessages();
    useJarvisStore.getState().setStreamingMessage("");
    setBubbleOpen(false);
    setShowHistory(false);
    setHistoryView(null);
    setHistoryQuery("");
    notify("Conversation cleared");
  };

  // Store fields for jaw-dropping features
  const clipboardStash = useJarvisStore((s) => s.clipboardStash);
  const addToClipboardStash = useJarvisStore((s) => s.addToClipboardStash);
  const clearClipboardStash = useJarvisStore((s) => s.clearClipboardStash);
  const ghostWorkers = useJarvisStore((s) => s.ghostWorkers);
  const startGhostWorker = useJarvisStore((s) => s.startGhostWorker);
  const updateGhostWorker = useJarvisStore((s) => s.updateGhostWorker);
  const screenReticle = useJarvisStore((s) => s.screenReticle);
  const setScreenReticle = useJarvisStore((s) => s.setScreenReticle);
  const orbIngestFeedback = useJarvisStore((s) => s.orbIngestFeedback);
  const setOrbIngestFeedback = useJarvisStore((s) => s.setOrbIngestFeedback);

  // New features store hooks
  const contextLeech = useJarvisStore((s) => s.contextLeech);
  const setContextLeech = useJarvisStore((s) => s.setContextLeech);
  const ghostCopilot = useJarvisStore((s) => s.ghostCopilot);
  const setGhostCopilot = useJarvisStore((s) => s.setGhostCopilot);
  const omniQuery = useJarvisStore((s) => s.omniQuery);
  const setOmniQuery = useJarvisStore((s) => s.setOmniQuery);
  const envHealth = useJarvisStore((s) => s.envHealth);
  const setEnvHealth = useJarvisStore((s) => s.setEnvHealth);
  const stagedFile = useJarvisStore((s) => s.stagedFile);
  const setStagedFile = useJarvisStore((s) => s.setStagedFile);

  const orbFileInputRef = useRef<HTMLInputElement>(null);
  const [orbUploading, setOrbUploading] = useState(false);

  const handleOrbFileUpload = async (file: File) => {
    setOrbUploading(true);
    notify(`Selecting ${file.name}…`);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const realPath = (file as any).path;
      if (realPath) {
        formData.append("filePath", realPath);
      }
      const res = await fetch("/api/files/upload", { method: "POST", body: formData });
      const data = await res.json();
      if (data.success) {
        useJarvisStore.getState().setStagedFile({
          name: data.name,
          path: data.path,
          size: data.size,
          type: data.type,
        });
        notify(`Staged ${data.name} in File Explorer`);
        useJarvisStore.getState().addMessage({
          role: "assistant",
          content: `Selected "${data.name}" (${data.size}) in File Explorer (${data.path}). You can now ask me to rename it, delete it, move it, or review it.`,
        });
        setInputOpen(true);
        setDraft("");
        setTimeout(() => inputRef.current?.focus(), 80);
      } else {
        notify(`Selection failed: ${data.error || "error"}`);
      }
    } catch (err: any) {
      notify(`Selection error: ${err.message || "failed"}`);
    } finally {
      setOrbUploading(false);
    }
  };

  const gazeRef = useRef<Gaze>({ x: 0, y: 0 });
  const inputRef = useRef<HTMLInputElement>(null);
  const omniInputRef = useRef<HTMLInputElement>(null);
  const copilotInputRef = useRef<HTMLInputElement>(null);
  const [inputOpen, setInputOpen] = useState(false);
  const [bubbleOpen, setBubbleOpen] = useState(false);
  // Copy + conversation history. The orb shows one reply at a time, so both
  // act on whatever is currently displayed: the latest reply, or an older one
  // the user picked out of the searchable log.
  const [copied, setCopied] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [historyQuery, setHistoryQuery] = useState("");
  const [historyView, setHistoryView] = useState<Message | null>(null);
  // The feature dock lives behind one button next to the composer — nothing
  // hangs under the orb until it is asked for.
  const [showFeatures, setShowFeatures] = useState(false);
  const [draft, setDraft] = useState("");

  // Feature modal trays
  const [showStash, setShowStash] = useState(false);
  const [showReticle, setShowReticle] = useState(false);
  const [showGhost, setShowGhost] = useState(false);
  const [showCircle, setShowCircle] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [statusNotification, setStatusNotification] = useState<string | null>(null);
  const [buildInfo, setBuildInfo] = useState<{ mode: string; distDir: string; buildId: string; commit: string; dirty: boolean } | null>(null);

  // New feature trays
  const [showLeech, setShowLeech] = useState(false);
  const [leechLoading, setLeechLoading] = useState(false);
  const [showCopilot, setShowCopilot] = useState(false);
  const [copilotInput, setCopilotInput] = useState("");
  const [copilotLoading, setCopilotLoading] = useState(false);
  const [showOmni, setShowOmni] = useState(false);
  const [omniInput, setOmniInput] = useState("");
  const [omniLoading, setOmniLoading] = useState(false);
  const [showEnvHeal, setShowEnvHeal] = useState(false);
  const [envHealLoading, setEnvHealLoading] = useState(false);
  const [healingId, setHealingId] = useState<string | null>(null);

  // ── Window Devourer ─────────────────────────────────────────────────────
  // The shell reports what is under the orb while dragging; the page owns the
  // theatre (card → gulp → digest) and the asking.
  const [devourPhase, setDevourPhase] = useState<DevourPhase>("idle");
  const [devourTarget, setDevourTarget] = useState<DevourTarget | null>(null);
  const [devourShot, setDevourShot] = useState<string | null>(null);
  const [devourBlank, setDevourBlank] = useState(false);
  const [devoured, setDevoured] = useState<{ title: string; app: string; context: string } | null>(null);
  const devourCardRef = useRef<HTMLDivElement>(null);
  const orbWrapRef = useRef<HTMLDivElement>(null);
  const devourTimer = useRef<number | null>(null);

  const notify = (msg: string) => {
    setStatusNotification(msg);
    setTimeout(() => setStatusNotification(null), 3600);
  };

  // ── Live browser awareness, copy-to-suggest dock, browser actions ───────
  const [awareness, setAwareness] = useState<BrowserAwareness>(EMPTY_AWARENESS);
  const awarenessRef = useRef<BrowserAwareness>(EMPTY_AWARENESS);
  const awSigRef = useRef("");
  const [clipSuggest, setClipSuggest] = useState<{ text: string; at: number } | null>(null);
  const [selDismissed, setSelDismissed] = useState("");
  const [dockBusy, setDockBusy] = useState("");
  const [dockClosing, setDockClosing] = useState(false);
  const [splitPick, setSplitPick] = useState("");
  const [insertPayload, setInsertPayload] = useState<InsertPayload | null>(null);
  const [insertBusy, setInsertBusy] = useState(false);
  const lastTargetRef = useRef<{ text: string; hwnd: number; title: string } | null>(null);
  const ignoreClipRef = useRef("");
  const [actPlan, setActPlan] = useState<ActPreview | null>(null);
  const actPlanRef = useRef<ActPreview | null>(null);
  const actTimer = useRef<number | null>(null);
  const pageHistRef = useRef<Record<string, PageTurn[]>>({});
  const lastPageAskRef = useRef<{ origin: string; at: number }>({ origin: "", at: 0 });

  const rawSelText = (clipSuggest?.text || awareness.selection.text || "").trim();
  const selText = rawSelText && rawSelText !== selDismissed ? rawSelText : "";
  const selSource = clipSuggest ? "clipboard" : awareness.selection.source;
  // Selecting the same text again later should raise the dock again.
  useEffect(() => {
    if (selDismissed && rawSelText !== selDismissed) setSelDismissed("");
  }, [rawSelText, selDismissed]);
  // A fresh page selection beats an older clipboard suggestion.
  useEffect(() => {
    if (!awareness.selection.text) return;
    setClipSuggest((cur) => (cur && cur.text !== awareness.selection.text ? null : cur));
  }, [awareness.selection.text]);
  // Same classifier as the system clipboard surface: options depend on what
  // was copied (code, link, video, question, error, message, article, …).
  const selDetection = useMemo(() => detectClip(selText), [selText]);
  const selChips = selDetection.actions;

  const applyAwareness = useCallback((next: BrowserAwareness) => {
    awarenessRef.current = next;
    const sig = JSON.stringify([
      next.attached,
      next.tab?.url,
      next.tabs.length,
      next.suggestions.map((s) => s.id),
      next.selection.text,
      next.selection.source,
    ]);
    if (sig !== awSigRef.current) {
      awSigRef.current = sig;
      setAwareness(next);
    }
  }, []);

  const refreshAwareness = useCallback(async () => {
    try {
      const res = await fetch("/api/orb/browser/awareness", {
        cache: "no-store",
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return;
      applyAwareness((await res.json()) as BrowserAwareness);
    } catch {
      /* no browser attached or server busy — keep the last state */
    }
  }, [applyAwareness]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem("jarvis.orb.pageHistory.v1");
      if (raw) pageHistRef.current = JSON.parse(raw);
    } catch {
      /* first run */
    }
    void refreshAwareness();
    // Poll even when the orb window is behind another window: Chromium can
    // report an Electron window as hidden while it is covered, and the orb
    // still needs to follow the active browser tab.
    const id = window.setInterval(() => {
      void refreshAwareness();
    }, 1900);
    const wake = () => void refreshAwareness();
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [refreshAwareness]);

  // Track the foreground app when text was selected in a non-browser app.
  useEffect(() => {
    const text = awareness.selection.text.trim();
    if (!text || selSource !== "app") return;
    if (lastTargetRef.current?.text === text) return;
    const id = window.setTimeout(() => {
      void fetch("/api/clipboard/target", { cache: "no-store" })
        .then((r) => r.json())
        .then((d: { hwnd?: number; title?: string }) => {
          if (d?.hwnd) lastTargetRef.current = { text, hwnd: Number(d.hwnd), title: String(d.title || "") };
        })
        .catch(() => {});
    }, 250);
    return () => window.clearTimeout(id);
  }, [awareness.selection.text, selSource]);

  // A fresh copy replaces the orb with the suggestion dock for a while.
  useEffect(() => {
    if (!clipSuggest) return;
    setBubbleOpen(false);
    setInputOpen(false);
    setShowFeatures(false);
    setShowHistory(false);
    setHistoryView(null);
    setVoiceMenu(false);
    const id = window.setTimeout(() => {
      setClipSuggest((cur) => (cur && cur.at === clipSuggest.at ? null : cur));
    }, 26_000);
    return () => window.clearTimeout(id);
  }, [clipSuggest]);

  const handleClipboard = useCallback((raw: string) => {
    const text = String(raw || "").trim();
    if (!text) return;
    // A result we wrote back ourselves must never pop the dock again.
    if (ignoreClipRef.current && ignoreClipRef.current.trim() === text) {
      ignoreClipRef.current = "";
      return;
    }
    useJarvisStore.getState().addToClipboardStash({ text, source: "OS Clipboard" });
    if (text.length < 3) return;
    setSelDismissed("");
    setDockClosing(false);
    setSplitPick("");
    setInsertPayload(null);
    setClipSuggest((prev) => (prev?.text === text ? prev : { text: text.slice(0, 4000), at: Date.now() }));
    // Remember which app was in front, so "Insert back" can paste there.
    void fetch("/api/clipboard/target", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { hwnd?: number; title?: string }) => {
        if (d?.hwnd) lastTargetRef.current = { text, hwnd: Number(d.hwnd), title: String(d.title || "") };
      })
      .catch(() => {});
  }, []);

  const addOrbTurn = (userText: string, assistantText: string, insert?: InsertPayload) => {
    const s = useJarvisStore.getState();
    s.setState("idle");
    s.setStreamingMessage("");
    s.addMessage({ role: "user", content: userText });
    s.addMessage({ role: "assistant", content: assistantText });
    setInsertPayload(insert ?? null);
    setHistoryView(null);
    setShowHistory(false);
    setBubbleOpen(true);
    setInputOpen(true);
    setComposerDismissed(false);
  };

  const setOrbBusy = (on: boolean) => {
    const s = useJarvisStore.getState();
    s.setStreamingMessage("");
    if (on) {
      setHistoryView(null);
      setShowHistory(false);
      setShowFeatures(false);
      setBubbleOpen(true);
      setInputOpen(true);
      setComposerDismissed(false);
      s.setState("thinking");
    } else {
      s.setState("idle");
    }
  };

  // Fade the dock out (200ms) before the next view appears.
  const foldDock = (done: () => void) => {
    setDockClosing(true);
    window.setTimeout(() => {
      setDockClosing(false);
      done();
    }, 210);
  };

  // Where an inserted result should go: back into the matching page field or
  // the app window the copy came from. Shared by model actions and local ones.
  const makeInsertPayload = (
    insertText: string,
    text: string,
    aw: BrowserAwareness,
    source: string
  ): InsertPayload | undefined => {
    if (!insertText) return undefined;
    const target = lastTargetRef.current?.text === text ? lastTargetRef.current : null;
    const flat = text.replace(/\s+/g, " ").trim();
    const flatSel = (aw.selection.text || "").replace(/\s+/g, " ").trim();
    const sameAsPageSelection =
      !!flatSel && flatSel.length >= 8 && (flat === flatSel || flat.startsWith(flatSel) || flatSel.startsWith(flat));
    const pageUrl =
      source === "page" ? aw.tab?.url || "" : source === "clipboard" && sameAsPageSelection ? aw.tab?.url || "" : "";
    return {
      text: insertText,
      original: text,
      hwnd: source !== "page" ? target?.hwnd || 0 : 0,
      appTitle: target?.title || "",
      pageUrl,
      source: pageUrl ? "page" : source === "app" ? "app" : "clipboard",
    };
  };

  // Zero-model actions for addresses / phone numbers / money.
  const runLocalClip = async (action: ClipAction) => {
    const text = selText;
    if (!text || dockBusy || dockClosing) return;
    const aw = awarenessRef.current;
    const label = action.label;
    const flat = text.replace(/\s+/g, " ").trim();
    setDockBusy(action.id);
    try {
      if (action.id === "split") {
        setDockBusy("");
        setSplitPick(text);
        return;
      }
      if (action.id === "open_map") {
        const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(flat)}`;
        const summary = await openFromText(url);
        setDockBusy("");
        foldDock(() => {
          setSelDismissed(text);
          setClipSuggest(null);
          addOrbTurn(`${label}: "${flat.slice(0, 80)}"`, `Opened the map for this address. ${summary}`);
        });
        return;
      }
      if (action.id === "call") {
        const formatted = formatPhone(text);
        const url = `tel:${formatted.replace(/[^\d+]/g, "")}`;
        if (window.jarvisOrb?.openExternal) window.jarvisOrb.openExternal(url);
        else window.location.href = url;
        setDockBusy("");
        foldDock(() => {
          setSelDismissed(text);
          setClipSuggest(null);
          addOrbTurn(`${label}: "${formatted}"`, `Opening your dialer: ${formatted}`);
        });
        return;
      }
      if (action.id === "format_fill" || action.id === "fill_phone") {
        const formatted = action.id === "format_fill" ? formatAddress(text) : formatPhone(text);
        const payload = makeInsertPayload(formatted, text, aw, selSource);
        setDockBusy("");
        foldDock(() => {
          setSelDismissed(text);
          setClipSuggest(null);
          addOrbTurn(`${label}: "${flat.slice(0, 80)}"`, `Formatted: ${formatted}`, payload);
        });
        return;
      }
      if (action.id === "convert") {
        const { amount, currency } = moneyParts(text);
        const target = currency === "INR" ? "USD" : "INR";
        const url = `https://www.google.com/search?q=${encodeURIComponent(`${amount} ${currency} to ${target}`)}`;
        const summary = await openFromText(url);
        setDockBusy("");
        foldDock(() => {
          setSelDismissed(text);
          setClipSuggest(null);
          addOrbTurn(`${label}: "${flat.slice(0, 80)}"`, `Opened a converter for ${formatMoney(amount, currency)} → ${target}. ${summary}`);
        });
        return;
      }
    } catch (e) {
      setDockBusy("");
      notify(e instanceof Error ? e.message : "Could not do that with this text");
    }
  };

  const pickSplit = (ways: number) => {
    const text = selText;
    if (!text) return;
    const result = splitMoney(text, ways);
    const aw = awarenessRef.current;
    const payload = makeInsertPayload(result.formatted, text, aw, selSource);
    const flat = text.replace(/\s+/g, " ").trim();
    setSplitPick("");
    foldDock(() => {
      setSelDismissed(text);
      setClipSuggest(null);
      addOrbTurn(`Split ${result.each} ways: "${flat.slice(0, 60)}"`, `Each person pays ${result.formatted}.`, payload);
    });
  };

  const openFromText = async (text: string): Promise<string> => {
    const urls = Array.from(
      new Set(
        (text.match(/\b(?:https?:\/\/|www\.)[^\s<>"'`)\]]+/gi) || []).map((u) =>
          (/^www\./i.test(u) ? `https://${u}` : u).replace(/[.,;:!?]+$/, "")
        )
      )
    ).slice(0, 4);
    if (!urls.length) {
      const gh = text.trim().match(/^([\w.-]+)\/([\w.-]+)$/);
      if (gh && window.jarvisOrb?.openExternal) {
        window.jarvisOrb.openExternal(`https://github.com/${gh[1]}/${gh[2]}`);
        return "Opened in your browser.";
      }
      throw new Error("No link found to open");
    }
    const res = await fetch("/api/orb/browser/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ urls }),
      signal: AbortSignal.timeout(25_000),
    });
    const data = await res.json();
    if (data.ok) {
      const n = Number(data.opened) || 1;
      return `Opened ${n} link${n > 1 ? "s" : ""} in a new tab${n > 1 ? "s" : ""}.`;
    }
    if (data.attached === false && window.jarvisOrb?.openExternal) {
      window.jarvisOrb.openExternal(urls[0]);
      return "Opened in your browser.";
    }
    throw new Error(data.error || "Could not open the link");
  };

  const runSelection = async (action: ClipAction) => {
    const text = selText;
    if (!text || dockBusy || dockClosing) return;
    const aw = awarenessRef.current;
    const label = action.label;
    const flat = text.replace(/\s+/g, " ");
    setDockBusy(action.id);
    try {
      if (action.id === "open") {
        const summary = await openFromText(text);
        setDockBusy("");
        foldDock(() => {
          setSelDismissed(text);
          setClipSuggest(null);
          addOrbTurn(`${label}: ${flat.slice(0, 100)}${flat.length > 100 ? "…" : ""}`, summary);
        });
        return;
      }
      if (["open_map", "call", "format_fill", "fill_phone", "convert", "split"].includes(action.id)) {
        await runLocalClip(action);
        return;
      }
      // Run the exact same clipboard action the OS clipboard card runs.
      const runClip = async () => {
        const res = await fetch("/api/clipboard/capture", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "act",
            id: action.id,
            kind: selDetection.kind,
            text,
            source:
              selSource === "clipboard"
                ? "system clipboard"
                : selSource === "page"
                  ? `browser page: ${aw.tab?.title || ""}`
                  : "app selection",
          }),
          signal: AbortSignal.timeout(45_000),
        });
        const json = await res.json().catch(() => ({}));
        return { ok: res.ok, data: json };
      };
      let clipRes = await runClip();
      const modelDown = (r: typeof clipRes) =>
        !!r.data?.result && /unreachable|could not reach a model|rate limit|busy/i.test(`${r.data.result.summary || ""} ${r.data.result.answer || ""}`);
      // One quick retry when the free model is briefly unavailable.
      if (modelDown(clipRes)) {
        await new Promise((r) => window.setTimeout(r, 900));
        clipRes = await runClip();
      }
      const { ok: clipOk, data } = clipRes;
      if (!clipOk || !data?.success || !data?.result) {
        setDockBusy("");
        notify(data?.error || "Could not do that with this text");
        return;
      }
      const r = data.result as {
        kind: string;
        actionId: string;
        title: string;
        summary: string;
        answer: string;
        code: string;
        language: string;
        applies: boolean;
        url?: string;
      };
      if (r.actionId === "open" && r.url) {
        const summary = await openFromText(r.url);
        setDockBusy("");
        foldDock(() => {
          setSelDismissed(text);
          setClipSuggest(null);
          addOrbTurn(`${label}: ${flat.slice(0, 100)}`, summary);
        });
        return;
      }
      const parts: string[] = [];
      const answer = String(r.answer || "").trim();
      const code = String(r.code || "").trim();
      if (answer) parts.push(answer);
      if (code && !answer.includes(code)) parts.push(`\`\`\`${r.language || ""}\n${code}\n\`\`\``);
      const assistantText = parts.join("\n\n") || r.summary || r.title || "Done.";
      // What goes back where it came from: code for code actions, text otherwise.
      const insertText =
        (r.applies && code) || (code && r.kind === "code") ? code : answer || code || String(r.summary || "").trim();
      // If the copy came from the selected text in the open browser tab, write
      // back into the page; otherwise paste into the app window it came from.
      const payload: InsertPayload | undefined = makeInsertPayload(insertText, text, aw, selSource);
      setDockBusy("");
      foldDock(() => {
        setSelDismissed(text);
        setClipSuggest(null);
        addOrbTurn(`${label}: "${flat.slice(0, 90)}${text.length > 90 ? "…" : ""}"`, assistantText, payload);
      });
    } catch (e) {
      setDockBusy("");
      notify(e instanceof Error ? e.message : "Could not do that with this text");
    } finally {
      void refreshAwareness();
    }
  };

  const insertBack = async () => {
    const p = insertPayload;
    if (!p || insertBusy) return;
    setInsertBusy(true);
    // Our own clipboard write must not raise the dock again.
    ignoreClipRef.current = p.text;
    const pageUrl = p.pageUrl || (p.source === "page" ? awarenessRef.current.tab?.url || "" : "");
    const dbg = (window as unknown as { __jarvisInsertDebug?: unknown });
    dbg.__jarvisInsertDebug = { started: true, pageUrl, hwnd: p.hwnd, source: p.source };
    try {
      const res = await fetch("/api/clipboard/insert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: p.text,
          hwnd: p.hwnd || undefined,
          tabUrl: pageUrl || undefined,
          original: p.original,
        }),
        signal: AbortSignal.timeout(20_000),
      });
      const raw = await res.text();
      let data: { ok?: boolean; copied?: boolean; error?: string; method?: string } = {};
      try {
        data = JSON.parse(raw);
      } catch {
        data = { ok: false, error: `HTTP ${res.status}: ${raw.slice(0, 120)}` };
      }
      dbg.__jarvisInsertDebug = {
        started: true,
        pageUrl,
        hwnd: p.hwnd,
        source: p.source,
        status: res.status,
        res: data,
      };
      if (data.ok) {
        notify(pageUrl ? "Inserted back into the page" : `Inserted back${p.appTitle ? ` into ${p.appTitle}` : ""}`);
        setInsertPayload(null);
      } else {
        notify(data.error || "The result is on your clipboard — press Ctrl+V.");
      }
    } catch (err) {
      ignoreClipRef.current = "";
      dbg.__jarvisInsertDebug = {
        started: true,
        pageUrl,
        hwnd: p.hwnd,
        source: p.source,
        error: err instanceof Error ? err.message : String(err),
      };
      notify("Could not insert the result");
    } finally {
      setInsertBusy(false);
    }
  };

  const runBrowserAsk = async (question: string, scope: "page" | "tabs" | "auto" = "auto") => {
    const aw = awarenessRef.current;
    let origin = "";
    try {
      origin = new URL(aw.tab?.url || "").origin;
    } catch {
      /* no active tab */
    }
    setOrbBusy(true);
    try {
      const history = scope === "tabs" ? [] : pageHistRef.current[origin] || [];
      const askOnce = async () => {
        const res = await fetch("/api/orb/browser/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question, scope, history, tabUrl: aw.tab?.url }),
          signal: AbortSignal.timeout(70_000),
        });
        return res.json();
      };
      let data = await askOnce();
      // A single quick retry covers a free model that is briefly busy.
      if ((!data.ok || !data.answer) && /busy|rate limit|try again|later/i.test(String(data.error || ""))) {
        await new Promise((r) => window.setTimeout(r, 600));
        data = await askOnce();
      }
      if (!data.ok || !data.answer) {
        addOrbTurn(question, `I could not answer that: ${data.error || "unknown error"}`);
        return;
      }
      if (data.scope === "page" && origin) {
        const list = [
          ...(pageHistRef.current[origin] || []),
          { question, answer: String(data.answer).slice(0, 1200) },
        ].slice(-6);
        pageHistRef.current[origin] = list;
        try {
          localStorage.setItem("jarvis.orb.pageHistory.v1", JSON.stringify(pageHistRef.current));
        } catch {
          /* storage full or blocked */
        }
        lastPageAskRef.current = { origin, at: Date.now() };
      }
      addOrbTurn(question, String(data.answer));
    } catch (e) {
      addOrbTurn(question, `I could not reach the page reader: ${e instanceof Error ? e.message : "network error"}`);
    }
  };

  const clearActTimer = () => {
    if (actTimer.current) {
      window.clearTimeout(actTimer.current);
      actTimer.current = null;
    }
  };

  const executeActPlan = async (plan: ActPreview, approved: boolean) => {
    clearActTimer();
    actPlanRef.current = null;
    setActPlan(null);
    setOrbBusy(true);
    try {
      const res = await fetch("/api/orb/browser/act", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage: "run", token: plan.token, approved }),
        signal: AbortSignal.timeout(40_000),
      });
      const data = await res.json();
      if (!data.ok) {
        addOrbTurn(plan.instruction, `I stopped: ${data.error || "the action failed"}`);
        return;
      }
      addOrbTurn(plan.instruction, `Done. ${data.detail || plan.plan.summary}.`);
    } catch (e) {
      addOrbTurn(plan.instruction, `The action failed: ${e instanceof Error ? e.message : "network error"}`);
    } finally {
      void refreshAwareness();
    }
  };

  const holdActPlan = (plan: ActPreview) => {
    clearActTimer();
    actPlanRef.current = plan;
    setActPlan(plan);
    setHistoryView(null);
    setShowHistory(false);
    setShowFeatures(false);
    setComposerDismissed(false);
    setBubbleOpen(false);
    setInputOpen(true);
    if (plan.plan.risk === "low") {
      actTimer.current = window.setTimeout(() => {
        const cur = actPlanRef.current;
        if (cur && cur.token === plan.token) void executeActPlan(cur, false);
      }, plan.autoRunMs || 1500);
    }
  };

  const confirmActPlan = (approved: boolean) => {
    const cur = actPlanRef.current;
    if (!cur) return;
    void executeActPlan(cur, approved);
  };

  const cancelActPlan = async () => {
    const cur = actPlanRef.current;
    if (!cur) return;
    clearActTimer();
    actPlanRef.current = null;
    setActPlan(null);
    setBubbleOpen(false);
    setInputOpen(false);
    notify("Cancelled");
    try {
      await fetch("/api/orb/browser/act", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage: "cancel", token: cur.token }),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      /* preview expires on its own */
    }
  };

  const startBrowserAction = async (instruction: string) => {
    setDraft("");
    setHistoryView(null);
    setShowHistory(false);
    setShowFeatures(false);
    setComposerDismissed(false);
    setInputOpen(true);
    try {
      const planOnce = async () => {
        const res = await fetch("/api/orb/browser/act", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // The server always plans against the tab that is active right now.
          body: JSON.stringify({ instruction, stage: "plan" }),
          signal: AbortSignal.timeout(45_000),
        });
        return res.json();
      };
      let data = await planOnce();
      // One quick retry when a free model is briefly busy.
      if (!data.handled && !data.ok && /busy|rate limit|try again|later/i.test(String(data.error || ""))) {
        await new Promise((r) => window.setTimeout(r, 700));
        data = await planOnce();
      }
      if (!data.handled) {
        // Not a browser action after all — hand it to the normal assistant.
        useJarvisStore.getState().queueCommand(instruction);
        return;
      }
      if (data.done) {
        if (data.ok) addOrbTurn(instruction, `Done. ${data.summary || "Action complete"}.`);
        else addOrbTurn(instruction, `I could not do that: ${data.error || "the browser did not respond"}`);
        void refreshAwareness();
        return;
      }
      if (!data.ok) {
        addOrbTurn(instruction, `I could not plan that: ${data.error || "unknown error"}`);
        return;
      }
      holdActPlan({ token: data.token, plan: data.plan, autoRunMs: data.autoRunMs || 1500, instruction });
    } catch {
      notify("Browser action failed");
      useJarvisStore.getState().queueCommand(instruction);
    }
  };

  const onSuggestion = (s: BrowserSuggestion) => {
    if (s.kind === "action") {
      if (s.prompt.toLowerCase().includes("fill this form")) {
        void startBrowserAction("Fill this form with sensible details from the page");
      } else {
        void startBrowserAction(s.prompt);
      }
    } else if (s.kind === "cross") {
      void runBrowserAsk(s.prompt, "tabs");
    } else {
      void runBrowserAsk(s.prompt, "page");
    }
  };

  // ── Action tape undo ────────────────────────────────────────────────────
  // The chip shows the newest reversible action. A single action undo runs
  // at once; a multi-action or skipped plan opens a small tray to confirm.
  const [undoItems,setUndoItems]=useState<UndoTapeItem[]>([])
  const [undoSelection,setUndoSelection]=useState("")
  const undoLatest=undoItems.find(item=>item.id===undoSelection)??undoItems[0]
  const [undoPlan, setUndoPlan] = useState<UndoPlanView | null>(null);
  const [showUndo, setShowUndo] = useState(false);
  const [undoBusy, setUndoBusy] = useState(false);
  const pendingUndoText = useRef<string | null>(null);

  const refreshTape = useCallback(async () => {
    try {
      const res = await fetch("/api/action-tape?limit=50", { cache: "no-store" });
      const data = await res.json();
      if(data?.ok){
        const available=(data.entries as UndoTapeItem[]).filter(item=>item.status==="applied"&&item.reversible&&Date.now()-item.at<7*86400000)
        setUndoItems(available)
        setUndoSelection(id=>available.some(item=>item.id===id)?id:"")
      }
    } catch {
      // tape offline; chip stays quiet
    }
  }, []);

  useEffect(() => {
    void refreshTape();
    const t = window.setInterval(() => {
      if (!document.hidden) void refreshTape();
    }, 12000);
    return () => window.clearInterval(t);
  }, [refreshTape]);

  // A finished command may have added a new undoable action.
  useEffect(() => {
    if (state === "idle" || state === "speaking") void refreshTape();
  }, [state, refreshTape]);

  const runUndoRequest = async (text?: string, confirm = false) => {
    if (undoBusy) return;
    setUndoBusy(true);
    try {
      const res = await fetch("/api/action-tape/undo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(text ? { text, confirm, expected:confirm?undoPlan?.plan.steps.map(step=>step.id):undefined } : { entryId:undoLatest?.id, confirm }),
      });
      const data = await res.json();
      if (data?.status === "needs_confirm") {
        pendingUndoText.current = text ?? null;
        setUndoPlan(data as UndoPlanView);
        setShowUndo(true);
        setInputOpen(false);
        return;
      }
      setUndoSelection("")
      setShowUndo(false);
      setUndoPlan(null);
      pendingUndoText.current = null;
      const msg = data?.message || data?.error || "Nothing to undo.";
      useJarvisStore.getState().addMessage({ role: "assistant", content: msg });
      setBubbleOpen(true);
      notify(msg);
      void refreshTape();
    } catch (err: any) {
      notify(`Undo failed: ${err?.message || "error"}`);
    } finally {
      setUndoBusy(false);
    }
  };

  const [dictating,setDictating]=useState(false);
  const [heard,setHeard]=useState("");
  const voiceRevision=useRef(0);
  const micBusy=useRef(false);
  const [voiceMenu,setVoiceMenu]=useState(false)
  const [handsFree,setHandsFree]=useState(false)
  const [wakeRequired,setWakeRequired]=useState(true)
  const continuous=useRef(false),wakeGate=useRef(true),armedUntil=useRef(0)
  const rearm=useRef<ReturnType<typeof setTimeout>|undefined>(undefined)
  const stopDictation=()=>{
    continuous.current=false;setHandsFree(false);armedUntil.current=0
    clearTimeout(rearm.current)
    voiceRevision.current++;micBusy.current=false;setDictating(false);setHeard("")
    const store=useJarvisStore.getState()
    store.setVoiceLevel(0)
    if(store.state==="listening")store.setState("idle")
    void window.jarvisOrb?.listen?.(false)
  }
  const scheduleNext=(delay=120)=>{
    clearTimeout(rearm.current)
    if(!continuous.current)return
    rearm.current=setTimeout(()=>{
      if(!continuous.current||micBusy.current)return
      if(window.speechSynthesis?.speaking||useJarvisStore.getState().state==="speaking"){scheduleNext(400);return}
      void toggleDictation(true)
    },delay)
  }
  const toggleDictation=async(auto=false)=>{
    const host=window.jarvisOrb;
    const rev=++voiceRevision.current;
    if(!auto&&(micBusy.current||continuous.current)){stopDictation();return}
    if(!host?.listen){stopDictation();return notify("Start the Windows Orb for local speech.")}
    micBusy.current=true;setDictating(true);setHeard("Starting microphone…");
    if(!auto)window.speechSynthesis?.cancel();
    try{
      const response=await fetch("/api/synapse?mode=voice_privacy",{cache:"no-store",signal:AbortSignal.timeout(3000)});
      if(!response.ok||(await response.json()).paused!==false)throw Error("Microphone paused. Check Jarvis privacy settings.");
      if(rev!==voiceRevision.current)return;
      if(!await host.listen(true))throw Error("Windows speech input is unavailable.");
    }catch(e){
      if(rev!==voiceRevision.current)return;
      stopDictation();
      notify(e instanceof Error?e.message:"Reconnect Jarvis and try again.");
    }
  };
  useEffect(()=>{
    const host=window.jarvisOrb;
    let lastPartial=0;
    const off=host?.speech?.(message=>{
      if(!micBusy.current)return;
      const store=useJarvisStore.getState()
      let text=message.text?.trim()||""
      const gated=continuous.current&&wakeGate.current&&Date.now()>armedUntil.current
      const wake=/^(?:(?:hey|hi|okay|ok)[,\s]+)?jarvis\b[\s,.!?-]*/i
      if(continuous.current&&(window.speechSynthesis?.speaking||store.state==="speaking")){
        void host?.listen?.(false);micBusy.current=false;setDictating(false);setHeard("");store.setVoiceLevel(0);scheduleNext(500);return
      }
      if(message.kind==="ready"){if(store.state==="idle")store.setState("listening");setHeard(gated?"Say “Jarvis”":"Listening…");return}
      if(message.kind==="level"){store.setVoiceLevel(Math.min(1,(message.level||0)/50));return}
      if(message.kind==="partial"){
        if (!text) {setHeard(gated?"Say “Jarvis”":"Listening…");return}
        if(gated&&!wake.test(text))return
        setHeard(text);
        if(Date.now()-lastPartial>500){
          lastPartial=Date.now();
          void fetch("/api/synapse",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"partial_transcript",text})}).catch(()=>{});
        }
        return;
      }
      micBusy.current=false;setDictating(false);setHeard("");store.setVoiceLevel(0)
      if(store.state==="listening")store.setState("idle")
      if(message.kind==="silence"&&continuous.current){scheduleNext();return}
      if(message.kind==="silence"){notify(text);return}
      if(message.kind==="error")stopDictation()
      if(message.kind==="error"){notify(text);setBubbleOpen(true);store.addMessage({role:"assistant",content:text});return}
      if(message.kind!=="final"&&message.kind!=="review")return;
      if(!text||isLikelyHallucination(text)||gated&&!wake.test(text)){
        if(!continuous.current)notify("I didn’t catch that. Try once more.")
        scheduleNext();return
      }
      const called=wake.test(text)
      text=text.replace(wake,"").trim()
      if(called&&!text&&continuous.current){armedUntil.current=Date.now()+7000;scheduleNext();return}
      armedUntil.current=0
      if(!text){notify("Say Jarvis followed by your command.");return}
      if(message.kind==="review"||needsVoiceReview(text)){
        stopDictation();setDraft(text);setInputOpen(true);notify("Review the command before sending.");return;
      }
      setInputOpen(true);setBubbleOpen(true);store.queueCommand(text);scheduleNext(480);
    });
    return ()=>{continuous.current=false;clearTimeout(rearm.current);off?.();void host?.listen?.(false)};
  },[]);

  /** One tap copies the reply exactly as written — steps, paths and all. */
  const copyReply = async (text: string) => {
    const value = (text || "").trim();
    if (!value) return;
    try {
      let copiedOk = false;
      if (navigator.clipboard?.writeText) {
        // The async clipboard API rejects when the window is not focused —
        // which is normal for an always-on-top orb. Fall through, don't fail.
        try {
          await navigator.clipboard.writeText(value);
          copiedOk = true;
        } catch {
          copiedOk = false;
        }
      }
      if (!copiedOk) {
        const ta = document.createElement("textarea");
        ta.value = value;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        // In Electron an unfocused window makes execCommand report false while
        // the OS clipboard is in fact updated (verified over CDP: the reply was
        // on the clipboard, the button still said "Copy"). Read back before
        // believing the boolean.
        if (!ok && navigator.clipboard?.readText) {
          try {
            copiedOk = (await navigator.clipboard.readText()).trim() === value;
          } catch {
            copiedOk = true; // copied, just not verifiable without focus
          }
        } else {
          copiedOk = ok;
        }
        if (!copiedOk) throw new Error("copy refused");
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
      notify("Reply copied");
    } catch {
      notify("Couldn't copy — select the text and press Ctrl+C");
    }
  };

  /** Newest first, filtered by whatever is typed. */
  const historyHits = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    return messages
      .filter((m) => (q ? m.content.toLowerCase().includes(q) : true))
      .slice()
      .reverse()
      .slice(0, 40);
  }, [messages, historyQuery]);

  const lastAssistant = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "assistant") return messages[i].content;
    }
    return "";
  }, [messages]);

  const bubbleText = streamingMessage || lastAssistant;

  // ── Boot ─────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (state !== "booting") return;
    const id = window.setTimeout(() => {
      useJarvisStore.getState().setBootComplete(true);
      useJarvisStore.getState().setState("idle");
    }, 1400);
    return () => window.clearTimeout(id);
  }, [state]);

  // ── Build identity (which implementation this Orb is running) ────────────
  useEffect(() => {
    let live = true;
    fetch("/api/orb/build", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (live && d) setBuildInfo(d); })
      .catch(() => {});
    return () => { live = false; };
  }, []);

  // ── Synapse Live WebSocket Session ──────────────────────────────────────
  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    let reconnectTimer: number | null = null;

    const connect = async () => {
      if (closed) return;
      try {
        const res = await fetch("/api/synapse?mode=ws_ensure");
        const data = (await res.json()) as { ok?: boolean; token?:string; ws?: { url?: string } };
        const wsUrl = data?.ws?.url || "ws://127.0.0.1:3099";
        if (closed) return;

        if(!data.token)throw Error("Missing session token");
        ws = new WebSocket(`${wsUrl}?sessionId=orb_desktop&token=${encodeURIComponent(data.token)}`);
        ws.onmessage = (msg) => {
          try {
            const ev = JSON.parse(String(msg.data)) as { type?: string; payload?: Record<string, any> };
            const store = useJarvisStore.getState();
            if (ev.type === "action.started") {
              store.setState("executing");
            } else if (ev.type === "task.progress" && Number(ev.payload?.activeTasks ?? 0) > 1) {
              store.setState("multitasking");
            } else if (ev.type === "approval.required") {
              store.setState("awaiting_approval");
              notify(String(ev.payload?.reason || "Approval required"));
            } else if (ev.type === "user.interrupted" || ev.type === "task.cancelled") {
              store.setState("idle");
              notify("Interrupted");
            } else if (ev.type === "action.completed" || ev.type==="action.failed" || ev.type==="task.cancelled") {
              store.setState("idle");
            } else if (ev.type === "session.error") {
              store.setState(ev.payload?.rateLimited ? "rate_limited" : "recovering");
            }
          } catch {
            // ignore malformed frame
          }
        };
        ws.onclose = () => {
          if (!closed) {
            reconnectTimer = window.setTimeout(connect, 5000);
          }
        };
      } catch {
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 8000);
        }
      }
    };

    void connect();
    return () => {
      closed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      try {
        ws?.close();
      } catch {
        // ignore
      }
    };
  }, [notify]);

  // ── Shell wiring ─────────────────────────────────────────────────────────
  useEffect(() => {
    const host = window.jarvisOrb;
    if (!host) return;

    let ignoring = true;
    void host.setIgnore(true);

    // Hit-testing runs off the shell's cursor samples, not DOM mousemove: the
    // window is click-through until this runs, so a forwarded mousemove is a
    // chicken-and-egg source. The shell knows exactly where the cursor is.
    const applyHitTest = (clientX: number, clientY: number) => {
      // A drag owns hit-testing (the shell makes the window click-through so it
      // can see the window underneath); fighting it here would hide the target.
      if (dragging.current) return;
      const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
      const hot = !!el?.closest("[data-orb-hit]");
      if (hot !== !ignoring) {
        ignoring = !hot;
        void host.setIgnore(ignoring);
      }
    };

    const stopCursor = host.onCursor((p) => {
      const cx = p.bx + p.w / 2;
      const cy = p.by + 52;
      const range = 240;
      gazeRef.current = {
        x: Math.max(-1, Math.min(1, (p.x - cx) / range)),
        y: Math.max(-1, Math.min(1, (p.y - cy) / range)),
      };
      applyHitTest(p.x - p.bx, p.y - p.by);
    });

    const stopClip = host.onClipboardChange?.((text) => {
      if (text && text.trim()) handleClipboard(text);
    });

    const stopEmergency = host.onEmergencyStop?.(() => {
      try {
        stopDictation();
        window.dispatchEvent(new Event("jarvis:stop-all"));
        void fetch("/api/synapse", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "emergency_stop", sessionId: "orb_desktop", reason: "Orb emergency stop" }),
        }).catch(() => {});
        window.speechSynthesis?.cancel();
      } catch {
        // ignore
      }
      const s = useJarvisStore.getState();
      s.setState("idle");
      s.setStreamingMessage("");
      notify("Emergency stop triggered");
    });

    const onMove = (e: MouseEvent) => applyHitTest(e.clientX, e.clientY);
    window.addEventListener("mousemove", onMove);

    return () => {
      stopCursor();
      stopClip?.();
      stopEmergency?.();
      window.removeEventListener("mousemove", onMove);
    };
  }, []);

  // ── Drag vs click ────────────────────────────────────────────────────────
  const dragging = useRef(false);

  const [composerDismissed, setComposerDismissed] = useState(false)
  const toggleComposer = useCallback(() => {
    // Pointer-down can blur the field before the native click settles.
    const visible = !!inputRef.current
    setComposerDismissed(visible)
    setInputOpen(!visible)
    setBubbleOpen(false)
    setShowFeatures(false)
    setShowHistory(false)
    setHistoryView(null)
  }, [])

  const onOrbPointerDown = async (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const host = window.jarvisOrb;
    if (!host) {
      toggleComposer();
      return;
    }
    dragging.current = true;
    await host.dragStart();
  };

  useEffect(() => {
    const host = window.jarvisOrb;
    if (!host) return;
    const finish = async () => {
      if (!dragging.current) return;
      dragging.current = false;
      const res = await host.dragEnd();
      // When the shell owns the gesture it also reports the settle, so a click
      // is not toggled twice.
      if (res && !res.moved && !res.shellOwned) {
        toggleComposer();
      }
    };
    const onUp = () => void finish();
    const onMove = (e: PointerEvent) => {
      if (dragging.current && e.buttons === 0) void finish();
    };
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("blur", onUp);
    return () => {
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("blur", onUp);
    };
  }, []);

  // ── Card lifetime ────────────────────────────────────────────────────────
  useEffect(() => {
    const receive = (event:Event) => {
      const text = (event as CustomEvent<string>).detail;
      setComposerDismissed(false);
      setBubbleOpen(true);
      if (needsVoiceReview(text)) {
        if (!draft.trim()) setDraft(text);
        setInputOpen(true);
        notify(draft.trim() ? "Finish your draft and resend from the phone." : "Review this phone command before sending.");
      } else notify("Received from phone");
    };
    window.addEventListener("jarvis:phone-turn",receive);
    return ()=>window.removeEventListener("jarvis:phone-turn",receive);
  },[draft]);

  useEffect(() => {
    if (!bubbleText || composerDismissed) return;
    setBubbleOpen(true);
    const id = window.setTimeout(() => setBubbleOpen(false), 28_000);
    return () => window.clearTimeout(id);
  }, [bubbleText, composerDismissed]);

  useEffect(() => {
    if (!inputOpen) return;
    setComposerDismissed(false)
    const id = window.setTimeout(() => inputRef.current?.focus(), 60);
    return () => window.clearTimeout(id);
  }, [inputOpen]);

  // ── 1. Drag & Drop Ingestion Singularity ─────────────────────────────────
  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(false);

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0];
      setOrbIngestFeedback({ active: true, label: file.name, kind: "file" });
      notify(`Absorbing & staging ${file.name}…`);

      // Stage in File Explorer directly in place
      try {
        const formData = new FormData();
        formData.append("file", file);
        const realPath = (file as any).path;
        if (realPath) {
          formData.append("filePath", realPath);
        }
        const res = await fetch("/api/files/upload", { method: "POST", body: formData });
        const data = await res.json();
        if (data.success) {
          useJarvisStore.getState().setStagedFile({
            name: data.name,
            path: data.path,
            size: data.size,
            type: data.type,
          });
          notify(`Staged ${data.name} in File Explorer`);
          useJarvisStore.getState().addMessage({
            role: "assistant",
            content: `Selected "${data.name}" (${data.size}) in File Explorer (${data.path}). You can now ask me to rename it, delete it, move it, or review it.`,
          });
          setInputOpen(true);
        }
      } catch (err: any) {
        console.error("Drop staging failed:", err);
      }

      if (file.type.startsWith("image/")) {
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = reader.result as string;
          useJarvisStore.getState().setCurrentScreenshot(dataUrl);
          useJarvisStore.getState().queueCommand(
            `[INGESTED IMAGE: ${file.name}] Analyze this image, extract any text and explain key elements.`
          );
          setOrbIngestFeedback(null);
        };
        reader.readAsDataURL(file);
        return;
      }

      try {
        const text = await file.text();
        const snippet = text.slice(0, 3500);
        // Only queue text prompt if file is text/code/readable
        if (!/[\x00-\x08\x0E-\x1F]/.test(snippet.slice(0, 500))) {
          useJarvisStore.getState().queueCommand(
            `[INGESTED FILE: ${file.name}]\nFile content snippet:\n\n${snippet}\n\nReview this file, explain what it does concisely, and point out any bugs or key logic.`
          );
        }
      } catch (err: any) {
        /* ignore binary file preview */
      }
      setOrbIngestFeedback(null);
      return;
    }

    const text = e.dataTransfer.getData("text/plain")?.trim();
    if (text) {
      notify("Absorbing snippet…");
      if (/^https?:\/\//i.test(text)) {
        useJarvisStore.getState().queueCommand(`Inspect and summarize link: ${text}`);
      } else {
        useJarvisStore.getState().queueCommand(`Analyze this ingested snippet:\n${text}`);
      }
    }
  };

  // ── 2. Screen Reticle Mode Trigger ──────────────────────────────────────
  const toggleReticle = async () => {
    if (showReticle) {
      setShowReticle(false);
      setScreenReticle(null);
      return;
    }
    setShowReticle(true);
    notify("Targeting screen elements…");
    try {
      const res = await fetch("/api/screen/ground", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: draft.trim() || "click the Subscribe button" }),
      });
      const data = await res.json();
      if (data?.match) {
        setScreenReticle({
          active: true,
          target: data.match.name,
          role: data.match.role,
          confidence: data.match.confidence,
          action: "Ready to Auto-Pilot",
          details: data.match.why?.join(" · ") || "Matched element",
        });
      } else {
        setScreenReticle({
          active: true,
          target: "Active Foreground Window",
          role: "window",
          confidence: 0.92,
          action: "Ready to Inspect",
          details: "Screen context acquired",
        });
      }
    } catch {
      setScreenReticle({
        active: true,
        target: "Screen Region",
        role: "element",
        confidence: 0.88,
        action: "Target Acquired",
      });
    }
  };

  const runAutoPilotAction = () => {
    if (!screenReticle?.target) return;
    notify(`Auto-piloting to "${screenReticle.target}"…`);
    useJarvisStore.getState().queueCommand(
      `[AUTO-PILOT ACTION] Target acquired: "${screenReticle.target}" (${screenReticle.role}). Execute recommended UI action and report result.`
    );
    setShowReticle(false);
    setScreenReticle(null);
  };

  // ── 3. Cross-App Magic Clipboard Stash ──────────────────────────────────
  const snagClipboard = async () => {
    try {
      let text = "";
      if (window.jarvisOrb?.getClipboard) {
        text = await window.jarvisOrb.getClipboard();
      } else if (navigator.clipboard?.readText) {
        text = await navigator.clipboard.readText();
      }
      if (!text?.trim()) {
        notify("Clipboard is currently empty");
        return;
      }
      addToClipboardStash({ text: text.trim(), source: "OS Clipboard" });
      notify("Snagged clip to Magic Stash!");
    } catch {
      notify("Could not read clipboard");
    }
  };

  const synthesizeStash = async (mode: "bug_report" | "summary") => {
    if (clipboardStash.length === 0) return;
    notify("Synthesizing multi-clip stash…");
    const formatted = clipboardStash
      .map((c, idx) => `Item ${idx + 1} [${c.kind.toUpperCase()}]: ${c.text}`)
      .join("\n\n---\n\n");

    const prompt =
      mode === "bug_report"
        ? `[MULTI-CLIP SYNTHESIS - BUG REPORT]\nSynthesize these ${clipboardStash.length} clipboard items into a formatted GitHub/Jira bug report with steps, expected/actual behavior, and root cause:\n\n${formatted}`
        : `[MULTI-CLIP SYNTHESIS - EXECUTIVE SUMMARY]\nSynthesize these ${clipboardStash.length} clipboard items into an executive 3-bullet summary with actionable takeaways:\n\n${formatted}`;

    useJarvisStore.getState().queueCommand(prompt);
    setShowStash(false);
  };

  // ── 4. Silent Ghost Worker (Real Background Autonomous Agent) ───────────
  const activePollers = useRef<Map<string, NodeJS.Timeout>>(new Map());

  const pollGhostWorker = (workerId: string) => {
    if (activePollers.current.has(workerId)) {
      clearInterval(activePollers.current.get(workerId)!);
    }

    const timer = setInterval(async () => {
      try {
        const res = await fetch("/api/ghost-worker", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "poll", workerId }),
        });
        const data = await res.json();
        if (data?.ok) {
          const isDone = data.status === "done";
          const isFailed = data.status === "failed";
          const needsApproval = data.status === "paused_checkpoint" || data.needsApproval;

          updateGhostWorker(workerId, {
            progress: data.progress,
            status: needsApproval ? "waiting_approval" : isDone ? "completed" : isFailed ? "failed" : "running",
            step: data.step,
            approvalPrompt: data.checkpointQuestion,
            result: data.result,
          });

          if (isDone || isFailed) {
            clearInterval(timer);
            activePollers.current.delete(workerId);
            if (isDone && data.result) {
              useJarvisStore.getState().addMessage({
                role: "assistant",
                content: `[Ghost Worker Deliverable]\n${data.result}`,
              });
              setBubbleOpen(true);
            }
            notify(isDone ? "Ghost Worker completed mission!" : "Ghost Worker ended.");
          }
        }
      } catch {
        // network retry
      }
    }, 2500);

    activePollers.current.set(workerId, timer);
  };

  const launchGhostWorker = async (explicitGoal?: string) => {
    let goal = (explicitGoal || draft).trim();
    if (goal.startsWith("/ghost")) {
      goal = goal.replace(/^\/ghost\s*/i, "").trim();
    }
    if (!goal) {
      setInputOpen(true);
      setDraft("/ghost ");
      notify("Type your mission for Ghost Worker & press Enter");
      setTimeout(() => inputRef.current?.focus(), 80);
      return;
    }
    setDraft("");
    setInputOpen(false);
    setShowGhost(true);
    notify("Spawning silent ghost worker…");

    try {
      const res = await fetch("/api/ghost-worker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "start", goal }),
      });
      const data = await res.json();
      if (data?.ok && data.workerId) {
        startGhostWorker({
          id: data.workerId,
          title: goal.slice(0, 36),
          goal,
          progress: data.progress || 15,
          status: data.status === "paused_checkpoint" ? "waiting_approval" : data.status || "running",
          step: data.step || "Deconstructing task",
        });

        pollGhostWorker(data.workerId);
      } else {
        notify(data?.error || "Failed to start ghost worker");
      }
    } catch {
      notify("Failed to spawn ghost worker");
    }
  };

  const approveGhostStep = async (worker: GhostWorker) => {
    notify("Checkpoint approved. Completing task…");
    try {
      await fetch("/api/ghost-worker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve", workerId: worker.id }),
      });
      updateGhostWorker(worker.id, {
        status: "running",
        step: "Checkpoint approved, continuing execution…",
        approvalPrompt: undefined,
      });
      pollGhostWorker(worker.id);
    } catch {
      notify("Failed to approve checkpoint");
    }
  };

  // ── 5. Circle-to-Act Teleportation (Real Screen Capture & ReAct) ─────────
  const triggerCircleAct = async (explicitInstruction?: string) => {
    let instruction = (explicitInstruction || draft).trim();
    if (instruction.startsWith("/act") || instruction.startsWith("/circle")) {
      instruction = instruction.replace(/^\/(?:act|circle)\s*/i, "").trim();
    }
    if (!instruction) {
      instruction = "Inspect active screen, summarize foreground app, and report any errors";
    }
    setDraft("");
    setInputOpen(false);
    setShowCircle(true);
    notify("Circle-to-Act scanning screen…");

    try {
      // Step 1: Capture live desktop context & window status
      const capRes = await fetch("/api/screenshot/capture?context=1");
      const capData = await capRes.json();
      const ctx = capData?.desktopContext || "Desktop active";

      // Step 2: Feed directly into the assistant's AI reasoning engine
      const prompt = `[CIRCLE-TO-ACT INSPECTION]\nDesktop Context:\n${ctx}\n\nTask: ${instruction}\nProvide an immediate, concise breakdown of the screen and recommended actions.`;

      useJarvisStore.getState().queueCommand(prompt);
      notify("Screen context sent to JARVIS");
    } catch {
      notify("Circle-to-Act screen capture failed");
    }
  };

  // ── Feature 1: Context Leech — Live Screen Co-Pilot ─────────────────────
  const triggerContextLeech = async () => {
    setLeechLoading(true);
    setShowLeech(true);
    notify("Context Leech absorbing screen…");
    try {
      let winTitles: string[] = [];
      if (window.jarvisOrb?.getActiveWindows) {
        winTitles = await window.jarvisOrb.getActiveWindows();
      }
      const res = await fetch("/api/orb/context-leech", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ activeWindows: winTitles }),
      });
      const data = await res.json();
      if (data?.ok) {
        setContextLeech({
          active: true,
          meetingTopic: data.meetingTopic,
          tacticalBullets: data.tacticalBullets || [],
          factChecks: data.factChecks || [],
          suggestedQuestions: data.suggestedQuestions || [],
          lastUpdated: Date.now(),
        });
        notify("Context absorbed ✓");
      } else {
        notify(data?.error || "Leech failed");
      }
    } catch {
      notify("Context Leech: network error");
    } finally {
      setLeechLoading(false);
    }
  };

  // ── Feature 3: Ghost Copilot — Bug Trapper ───────────────────────────────
  const triggerGhostCopilot = async (errorTrace?: string) => {
    const trace = (errorTrace || copilotInput).trim();
    if (!trace) {
      setShowCopilot(true);
      setTimeout(() => copilotInputRef.current?.focus(), 80);
      notify("Paste error trace & press Enter");
      return;
    }
    setCopilotLoading(true);
    notify("Ghost Copilot analyzing error…");
    try {
      const res = await fetch("/api/orb/copilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "diagnose", errorTrace: trace }),
      });
      const data = await res.json();
      if (data?.ok) {
        setGhostCopilot({
          active: true,
          file: data.file || "unknown",
          line: data.line,
          errorSummary: data.errorSummary || "Error detected",
          explanation: data.explanation || "",
          proposedPatch: data.proposedPatch || "",
          originalSnippet: data.originalSnippet,
          patchedSnippet: data.patchedSnippet,
          detectedAt: Date.now(),
        });
        setShowCopilot(true);
        notify("Diagnosis complete ✓");
      } else {
        notify(data?.error || "Copilot failed");
      }
    } catch {
      notify("Ghost Copilot: network error");
    } finally {
      setCopilotLoading(false);
    }
  };

  const applyGhostCopilotFix = async () => {
    if (!ghostCopilot) return;
    notify("Applying patch with safety backup…");
    try {
      const res = await fetch("/api/orb/copilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply",
          file: ghostCopilot.file,
          patchedCode: ghostCopilot.patchedSnippet || ghostCopilot.proposedPatch,
        }),
      });
      const data = await res.json();
      if (data?.ok) {
        notify(`✓ Patch applied to ${ghostCopilot.file} (.bak saved)`);
        setGhostCopilot({ ...ghostCopilot, active: false });
        setShowCopilot(false);
      } else {
        notify(data?.error || "Patch apply failed");
      }
    } catch {
      notify("Apply fix: network error");
    }
  };

  // ── Feature 4: Omni-Query — Universal OS Deep Search ─────────────────────
  const runOmniSearch = async (queryOverride?: string) => {
    const q = (queryOverride || omniInput).trim();
    if (!q) {
      setShowOmni(true);
      setTimeout(() => omniInputRef.current?.focus(), 80);
      notify("Type a search query & press Enter");
      return;
    }
    setOmniLoading(true);
    notify("Omni-Query searching…");
    try {
      const res = await fetch("/api/orb/omni-query", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "search", query: q }),
      });
      const data = await res.json();
      if (data?.ok) {
        setOmniQuery({
          query: q,
          totalFound: data.totalFound,
          files: data.files || [],
          scannedPath: data.scannedPath,
        });
        setShowOmni(true);
        notify(`Found ${data.totalFound} file(s)`);
      } else {
        notify(data?.error || "Omni-Query failed");
      }
    } catch {
      notify("Omni-Query: network error");
    } finally {
      setOmniLoading(false);
    }
  };

  const openOmniFile = async (filePath: string) => {
    if ((window.jarvisOrb as any)?.openPath) {
      await (window.jarvisOrb as any).openPath(filePath);
      return;
    }
    await fetch("/api/orb/omni-query", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "open", filePath }),
    });
  };

  // ── Feature 6: Self-Healing Environment Daemon ───────────────────────────
  const scanEnvHealth = async () => {
    setEnvHealLoading(true);
    notify("Scanning dev environment…");
    try {
      const res = await fetch("/api/orb/env-heal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "scan" }),
      });
      const data = await res.json();
      if (data?.ok) {
        setEnvHealth({
          healthy: data.healthy,
          issues: data.issues || [],
          lastChecked: Date.now(),
        });
        setShowEnvHeal(true);
        notify(data.healthy ? "Environment healthy ✓" : `${data.issues.length} issue(s) detected`);
      } else {
        notify(data?.error || "Scan failed");
      }
    } catch {
      notify("Env Heal: network error");
    } finally {
      setEnvHealLoading(false);
    }
  };

  const healEnvIssue = async (issue: { id: string; type: string; pid?: number }) => {
    setHealingId(issue.id);
    notify(`Healing: ${issue.id}…`);
    try {
      const res = await fetch("/api/orb/env-heal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "heal", issueId: issue.id, type: issue.type, pid: issue.pid }),
      });
      const data = await res.json();
      if (data?.ok) {
        notify(`✓ ${data.message}`);
        if (envHealth) {
          const remaining = envHealth.issues.filter((i) => i.id !== issue.id);
          setEnvHealth({ ...envHealth, issues: remaining, healthy: remaining.length === 0 });
        }
      } else {
        notify(data?.error || "Heal failed");
      }
    } catch {
      notify("Heal: network error");
    } finally {
      setHealingId(null);
    }
  };

  // ── Window Devourer ─────────────────────────────────────────────────────
  /** The gulp: the target card leaves the world and becomes the orb. */
  const swallow = useCallback(async () => {
    setDevourPhase("swallow");
    const card = devourCardRef.current;
    const orb = orbWrapRef.current;
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (card && orb && !reduced) {
      const c = card.getBoundingClientRect();
      const o = orb.getBoundingClientRect();
      const dx = o.left + o.width / 2 - (c.left + c.width / 2);
      const dy = o.top + o.height / 2 - (c.top + c.height / 2);
      const flight = card.animate(
        [
          { transform: "translate3d(0,0,0) scale(1)", opacity: 1, filter: "blur(0px)", offset: 0 },
          {
            transform: `translate3d(${(dx * 0.42).toFixed(1)}px, ${(dy * 0.42).toFixed(1)}px, 0) scale(0.62)`,
            opacity: 0.92,
            filter: "blur(1px)",
            offset: 0.5,
          },
          {
            transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(0.04) rotate(-3deg)`,
            opacity: 0,
            filter: "blur(6px)",
            offset: 1,
          },
        ],
        { duration: 520, easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "forwards" }
      );
      await flight.finished.catch(() => {});
    } else {
      await new Promise((r) => window.setTimeout(r, 90));
    }

    setDevourPhase("digest");
    if (devourTimer.current) window.clearTimeout(devourTimer.current);
    devourTimer.current = window.setTimeout(() => {
      setDevourPhase("idle");
      setDevourShot(null);
      setDevourBlank(false);
    }, 2800);
  }, []);

  /** Ask about what was just swallowed — one model call, through the real pipeline. */
  const digest = useCallback(async (target: DevourTarget, capture: WindowCapture | null) => {
    const blank = !capture?.ok || !!capture?.blank;
    try {
      const res = await fetch("/api/orb/window-devour", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: target.title, blank, hasFrame: !!capture?.dataUrl }),
      });
      const data = await res.json();
      if (!data?.ok) {
        notify(data?.error || "Could not read that window");
        return;
      }

      setDevoured({ title: data.raw, app: data.app, context: data.context });
      notify(blank ? `Swallowed ${data.app} · frame protected` : `Swallowed ${data.app}`);

      // The window's pixels become the context the assistant answers from.
      if (capture?.dataUrl && !blank) {
        useJarvisStore.getState().setCurrentScreenshot(capture.dataUrl);
      }
      useJarvisStore.getState().queueCommand(data.context);
    } catch {
      notify("Window Devourer: network error");
    }
  }, []);

  const handleDevourDrop = useCallback(
    (payload: DevourDropPayload) => {
      dragging.current = false;
      const commit = (payload as { commit?: boolean } | null)?.commit === true;
      const log = (window as unknown as { __jarvisDevourEvents?: string[] }).__jarvisDevourEvents;
      log?.push(`drop:moved=${payload?.moved}:commit=${commit}:${payload?.target?.title ?? "none"}`);
      if (!payload?.moved) {
        setDevourPhase("idle");
        setDevourTarget(null);
        toggleComposer();
        return;
      }
      if (!payload.target) {
        setDevourPhase("idle");
        setDevourTarget(null);
        return;
      }
      // Moving the orb is not eating it: only a shift-committed drop swallows,
      // so a casual drag across an app never spends a question.
      if (!commit) {
        setDevourPhase("idle");
        setDevourTarget(null);
        return;
      }
      setDevourShot(null);
      setDevourBlank(false);
      setDevourTarget(payload.target);
      setDevourPhase("locked");
      void swallow();
    },
    [swallow]
  );

  const handleDevourCapture = useCallback(
    (payload: { target: DevourTarget; capture: WindowCapture }) => {
      if (!payload?.capture) return;
      if (payload.capture.ok && payload.capture.dataUrl) {
        setDevourShot(payload.capture.dataUrl);
        setDevourBlank(!!payload.capture.blank);
      }
      void digest(payload.target, payload.capture);
    },
    [digest]
  );

  useEffect(() => {
    const log = (window as unknown as { __jarvisDevourEvents?: string[] }).__jarvisDevourEvents;
    log?.push(`phase:${devourPhase}`);
  }, [devourPhase]);

  const dropRef = useRef(handleDevourDrop);
  const captureRef = useRef(handleDevourCapture);
  dropRef.current = handleDevourDrop;
  captureRef.current = handleDevourCapture;

  // The shell drives the gesture; these are its three reports.
  useEffect(() => {
    const host = window.jarvisOrb;
    if (!host?.onDevourTarget) return;

    const seen: string[] = [];
    (window as unknown as { __jarvisDevourEvents?: string[] }).__jarvisDevourEvents = seen;

    const stopTarget = host.onDevourTarget((target) => {
      seen.push(target ? target.title : "(none)");
      if (!target) {
        setDevourTarget(null);
        setDevourPhase((p) => (p === "locked" ? "idle" : p));
        return;
      }
      setDevourTarget(target);
      setDevourPhase((p) => (p === "idle" ? "locked" : p));
    });
    const stopDrop = host.onDevourDrop?.((payload) => dropRef.current(payload));
    const stopCapture = host.onDevourCapture?.((payload) => captureRef.current(payload));

    return () => {
      stopTarget();
      stopDrop?.();
      stopCapture?.();
      delete (window as unknown as { __jarvisDevourEvents?: string[] }).__jarvisDevourEvents;
      if (devourTimer.current) window.clearTimeout(devourTimer.current);
    };
  }, []);

  // Dev-only handle so the e2e suite can exercise the drop path without
  // hijacking the physical mouse. Stripped from production bundles.
  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    const w = window as unknown as {
      __jarvisDevourDrop?: (target: DevourTarget) => void;
      __jarvisDevourCapture?: (target: DevourTarget) => Promise<WindowCapture | null>;
    };
    w.__jarvisDevourDrop = (target: DevourTarget) => dropRef.current({ moved: true, target });
    w.__jarvisDevourCapture = async (target: DevourTarget) => {
      const capture = (await window.jarvisOrb?.captureWindow?.(target.title)) ?? null;
      if (capture) captureRef.current({ target, capture });
      return capture;
    };
    return () => {
      delete w.__jarvisDevourDrop;
      delete w.__jarvisDevourCapture;
    };
  }, []);

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text) return;

    if (text === "/clear" || text === "clear") {
      handleClearConvo();
      setDraft("");
      setInputOpen(false);
      return;
    }

    if (text.startsWith("/leech")) { void triggerContextLeech(); setDraft(""); return; }
    if (text.startsWith("/copilot")) { void triggerGhostCopilot(text.replace(/^\/copilot\s*/i, "")); setDraft(""); return; }
    if (text.startsWith("/omni")) { const q = text.replace(/^\/omni\s*/i, ""); setOmniInput(q); void runOmniSearch(q); setDraft(""); return; }
    if (text.startsWith("/heal")) { void scanEnvHealth(); setDraft(""); return; }
    if (text === "/spit") {
      setDevoured(null);
      setDevourTarget(null);
      setDevourShot(null);
      notify("Released the window");
      setDraft("");
      return;
    }

    if (text.startsWith("/ghost")) {
      void launchGhostWorker(text);
      return;
    }
    if (text.startsWith("/reticle") || text.startsWith("/target")) {
      void toggleReticle();
      setDraft("");
      return;
    }
    if (text.startsWith("/circle") || text.startsWith("/act")) {
      void triggerCircleAct(text);
      return;
    }

    // ── Cross-device: type / insert text at the phone cursor ──
    if (/\b(?:insert|type|put|paste|send)\b/i.test(text) && /\b(?:on|to|into)\s+(?:my\s+|the\s+)?phone\b/i.test(text)) {
      setDraft("");
      setInputOpen(true);
      const quoted = text.match(/["“](.+?)["”]|'(.+?)'/);
      let content = quoted ? quoted[1] || quoted[2] || "" : "";
      if (!content.trim()) {
        try {
          content = (await window.jarvisOrb?.getClipboard?.()) || "";
        } catch {
          content = "";
        }
        if (!content.trim()) {
          try {
            content = await navigator.clipboard.readText();
          } catch {
            content = "";
          }
        }
        if (!content.trim()) content = insertPayload?.text || lastAssistant || "";
      }
      content = content.trim();
      if (!content) {
        addOrbTurn(text, "There is nothing to insert. Copy some text, or say: type \"hello\" on my phone.");
        return;
      }
      const preview = `"${content.replace(/\s+/g, " ").slice(0, 70)}${content.length > 70 ? "…" : ""}"`;
      try {
        const res = await fetch("/api/continuity/action?soft=1", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "keyboardInsert", text: content.slice(0, 2000) }),
          signal: AbortSignal.timeout(9000),
        });
        const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (res.ok && data.ok !== false && !data.error) {
          addOrbTurn(`Insert on phone: ${preview}`, "Typed it on your phone at the cursor.");
        } else {
          addOrbTurn(
            `Insert on phone: ${preview}`,
            data.error ||
              "I could not type on your phone. Open the Jarvis Universal Keyboard on your phone, tap Connect, then focus the typing field."
          );
        }
      } catch {
        addOrbTurn(`Insert on phone: ${preview}`, "Could not reach the phone bridge. Check that Phone Remote is running on the laptop.");
      }
      return;
    }

    // Undo requests use the action tape, not the file-command parser.
    if (/^(?:please |can you |could you )*(undo|revert|roll back|rewind|take back|unsend|un-do)\b/i.test(text)) {
      setDraft("");
      setInputOpen(false);
      void runUndoRequest(text, false);
      return;
    }

    // ── Direct File Explorer Command Handling in Orb ──
    const currentStaged = useJarvisStore.getState().stagedFile;
    const cleanLower = text.toLowerCase().trim();
    const deletion=/\b(?:delete|remove|trash|destroy)\b/i.test(text)
    if(currentStaged&&deletion){
      const named=/^(?:delete|remove|trash) (?:it|this|this file|the file)$/i.test(text)
      const name=currentStaged.name
      const parent=currentStaged.path?.split(/[\\/]/).at(-2)
      if(named&&parent&&/^[\p{L}\d ()._-]+$/u.test(name+parent)){
        setDraft("")
        setInputOpen(true)
        useJarvisStore.getState().queueCommand("delete "+name+" from "+parent+" [staged "+currentStaged.path+"]")
        return
      }
    }
    const isFileCmd = !deletion && !!currentStaged && !/\b(?:and|then|while|also)\b/i.test(cleanLower) && (
      (currentStaged && /\b(rename|delete|remove|trash|move|copy|duplicate|reveal|open|show|what|check)\b/i.test(cleanLower)) ||
      /\b(?:rename|change\s+(?:the\s+)?name\s+of)\b/i.test(cleanLower) ||
      /\b(?:delete|remove|trash|destroy)\b[\s\S]*?\b(?:file|folder|directory|it|this|document|screenshot|\.\w{2,5})\b/i.test(cleanLower) ||
      /\b(?:move|copy|duplicate)\b[\s\S]*?\bto\b/i.test(cleanLower) ||
      (!!currentStaged &&
        /\b(?:put|place|send|transfer|shift|take|drag)\b[\s\S]*?\b(?:to|into|in|on|onto)\b/i.test(cleanLower)) ||
      /\b(?:create|make|new)\s+(?:a\s+)?(?:folder|directory)\b/i.test(cleanLower) ||
      /\b(?:reveal|open|show)\b[\s\S]*?\b(?:in\s+(?:file\s+)?explorer|file\s+explorer|downloads\s+folder|desktop\s+folder|documents\s+folder)\b/i.test(cleanLower));

    if (isFileCmd) {
      setDraft("");
      setInputOpen(false);
      notify("Processing File Explorer command…");
      try {
        const res = await fetch("/api/files/manage", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            command: text,
            contextFile: currentStaged,
          }),
        });
        const data = await res.json();
        if (data.ok) {
          if (data.action === "rename" && data.newPath) {
            useJarvisStore.getState().setStagedFile({
              name: data.newName,
              path: data.newPath,
              size: currentStaged?.size || "",
              type: currentStaged?.type || "",
            });
          } else if (data.action === "delete") {
            useJarvisStore.getState().setStagedFile(null);
          } else if (data.action === "move" && data.destPath) {
            useJarvisStore.getState().setStagedFile({
              name: data.fileName,
              path: data.destPath,
              size: currentStaged?.size || "",
              type: currentStaged?.type || "",
            });
          }
          const msg = data.message || "File Explorer action completed.";
          useJarvisStore.getState().addMessage({
            role: "assistant",
            content: msg,
          });
          setBubbleOpen(true);
          notify(msg);
          return;
        } else {
          const errMsg = `File operation failed: ${data.error || "Unknown error"}`;
          useJarvisStore.getState().addMessage({
            role: "assistant",
            content: errMsg,
          });
          setBubbleOpen(true);
          notify(errMsg);
          return;
        }
      } catch (err: any) {
        notify(`File error: ${err.message || "failed"}`);
        return;
      }
    }

    // ── Live browser + page awareness routing ───────────────────────────────
    if (actPlanRef.current) void cancelActPlan();
    const aw = awarenessRef.current;
    const awOn = aw.attached || aw.tabs.length > 0;
    setShowHistory(false);
    setHistoryView(null);
    if (text.toLowerCase() === "/tabs") {
      setDraft("");
      void runBrowserAsk("List my open tabs and say in one line what each one is about.", "tabs");
      return;
    }
    if (TAB_JANITOR_RE.test(text)) {
      setDraft("");
      void startBrowserAction(text);
      return;
    }
    if (awOn && BROWSER_ACTION_START_RE.test(text)) {
      void startBrowserAction(text);
      return;
    }
    if (awOn && aw.tabs.length >= 2 && CROSS_TAB_RE.test(text)) {
      setDraft("");
      void runBrowserAsk(text, "tabs");
      return;
    }
    if (awOn && aw.attached && PAGE_QUESTION_RE.test(text)) {
      setDraft("");
      void runBrowserAsk(text, "page");
      return;
    }
    // Short follow-ups right after a page answer stay on the same page.
    if (awOn && aw.attached && PAGE_FOLLOWUP_RE.test(text) && text.length <= 90) {
      let origin = "";
      try {
        origin = new URL(aw.tab?.url || "").origin;
      } catch {
        /* no tab */
      }
      const last = lastPageAskRef.current;
      if (origin && last.origin === origin && Date.now() - last.at < 180_000) {
        setDraft("");
        void runBrowserAsk(text, "page");
        return;
      }
    }

    // Once a window is inside the orb, follow-up questions are about it.
    const focus = devoured && /\b(this|that|it|here|these|those)\b/i.test(text) ? `[FOCUS: ${devoured.title}]\n` : "";
    setShowHistory(false);
    setHistoryView(null);
    setInputOpen(true);
    setDraft("");
    useJarvisStore.getState().queueCommand(`${focus}${text}`);
  };

  const activeGhost = ghostWorkers.find((w) => w.status === "running" || w.status === "waiting_approval");
  const cardOpen =
    showFeatures ||
    inputOpen ||
    bubbleOpen ||
    showHistory ||
    !!historyView ||
    showStash ||
    showReticle ||
    showGhost ||
    showLeech ||
    showCopilot ||
    showOmni ||
    showEnvHeal ||
    showUndo ||
    !!stagedFile ||
    !!actPlan ||
    devourPhase !== "idle" ||
    (state === "thinking" && !composerDismissed) ||
    state === "listening";

  // ── Dynamic window resize when card / panels open ────────────────────────
  useEffect(() => {
    if (window.jarvisOrb?.resize) {
      if (cardOpen) {
        // Fixed height: the feature burst borrows room from the conversation
        // pane instead of making the whole window grow.
        void window.jarvisOrb.resize({ width: 372, height: 510 });
      } else {
        setVoiceMenu(false)
        void window.jarvisOrb.resize({ width: 372, height: 330 });
      }
    }
  }, [cardOpen]);


  // Copy / selection turns the orb into a suggestion capsule: the globe
  // shrinks away while the capsule blooms from its spot.
  const morphing = !!selText && !cardOpen && !dockClosing;
  useEffect(() => {
    const el = orbWrapRef.current;
    if (!el) return;
    el.style.transition = "transform 220ms ease, opacity 180ms ease";
    el.style.transformOrigin = "50% 46%";
    if (morphing) {
      el.style.transform = "scale(0.86)";
      el.style.opacity = "0";
      el.style.filter = "";
      el.style.pointerEvents = "none";
    } else {
      el.style.transform = "";
      el.style.opacity = "";
      el.style.filter = "";
      el.style.pointerEvents = "";
    }
  }, [morphing]);

  let content: React.ReactNode = null;
  if (streamingMessage) {
    content = (
      <>
        {formatOrbContent(streamingMessage)}
        <span className="ml-0.5 inline-block h-[11px] w-[1.5px] translate-y-[2px] animate-pulse bg-white/50" />
      </>
    );
  } else if (state === "thinking") {
    content = (
      <span className="inline-flex items-center gap-1 py-1 text-white/35">
        <span className="h-[3px] w-[3px] animate-bounce rounded-full bg-current [animation-delay:-0.2s]" />
        <span className="h-[3px] w-[3px] animate-bounce rounded-full bg-current [animation-delay:-0.1s]" />
        <span className="h-[3px] w-[3px] animate-bounce rounded-full bg-current" />
      </span>
    );
  } else if (bubbleText) {
    content = formatOrbContent(bubbleText);
  } else if (state === "listening") {
    content = <span className="text-white/40">Listening…</span>;
  }

  // An older reply, opened from History, takes over the bubble until closed.
  if (historyView) content = formatOrbContent(historyView.content);

  return (
    <main
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setIsDraggingOver(true);
      }}
      onDragEnter={(e) => {
        e.preventDefault();
        setIsDraggingOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setIsDraggingOver(false);
        }
      }}
      onDrop={handleDrop}
      className="orb-surface relative flex h-screen w-screen select-none flex-col items-center overflow-hidden bg-transparent font-rajdhani"
    >
      {/* The real assistant — headless CommandBar */}
      <div aria-hidden className="hidden">
        <CommandBar />
      </div>

      {/* ── The Orb Core ── */}
      <Island listening={dictating} transcript={heard} onListen={()=>void toggleDictation()} wrap={orbWrapRef} gaze={gazeRef} onPress={onOrbPointerDown}
        ingest={isDraggingOver} devour={devourPhase} shot={devourShot}
        worker={activeGhost} toast={statusNotification} panel={cardOpen} />

      {/* ── Window Devourer: the window the orb is about to eat ── */}
      {devourPhase !== "idle" && devourTarget && (
        <div
          ref={devourCardRef}
          className="devour-card"
          aria-live="polite"
          data-devour-phase={devourPhase}
        >
          <div className="devour-card__sheen" />
          <div className="devour-card__eyebrow">
            {devourPhase === "locked"
              ? "⇧ + RELEASE TO SWALLOW"
              : devourPhase === "swallow"
                ? "ABSORBING"
                : "DIGESTING"}
          </div>
          <div className="devour-card__title">{devourTarget.title}</div>
          <div className="devour-card__meta">
            <span className="devour-card__dot" />
            {devourBlank ? "frame protected" : "live window"}
          </div>
          {devourShot && (
            <img className="devour-card__shot" src={devourShot} alt="" draggable={false} />
          )}
        </div>
      )}

      <style>{`
        .devour-card {
          position: absolute; left: 44px; top: 112px; width: 232px;
          padding: 9px 12px 11px; border-radius: 18px; overflow: hidden;
          background: linear-gradient(158deg, rgba(18,30,42,0.94), rgba(6,11,18,0.96));
          border: 1px solid rgba(150,225,255,0.22);
          box-shadow: 0 22px 50px -14px rgba(0,0,0,0.9),
                      0 1px 0 rgba(255,255,255,0.15) inset;
          backdrop-filter: blur(18px) saturate(140%);
          transform-origin: 50% 50%; will-change: transform, opacity, filter;
          pointer-events: none;
          animation: devour-in 240ms cubic-bezier(0.22, 1, 0.36, 1) both;
        }
        .devour-card__sheen {
          position: absolute; inset: 0 0 auto 0; height: 45%;
          background: linear-gradient(180deg, rgba(255,255,255,0.09), transparent);
          pointer-events: none;
        }
        .devour-card__eyebrow {
          font-family: var(--font-orbitron, inherit); font-size: 7px;
          letter-spacing: 0.26em; color: rgba(141,227,255,0.75);
        }
        .devour-card__title {
          margin-top: 3px; font-size: 11px; line-height: 1.35; font-weight: 600;
          color: rgba(255,255,255,0.92);
          display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
          overflow: hidden;
        }
        .devour-card__meta {
          display: flex; align-items: center; gap: 5px; margin-top: 5px;
          font-size: 8px; letter-spacing: 0.06em; color: rgba(255,255,255,0.38);
        }
        .devour-card__dot {
          width: 4px; height: 4px; border-radius: 999px;
          background: rgba(110,231,168,0.95);
          box-shadow: 0 0 6px rgba(110,231,168,0.8);
        }
        .devour-card__shot {
          display: block; width: 100%; height: 52px; margin-top: 8px;
          object-fit: cover; border-radius: 10px;
          opacity: 0.85; filter: saturate(115%);
          box-shadow: 0 0 0 1px rgba(255,255,255,0.06) inset;
        }
        @keyframes devour-in {
          from { opacity: 0; transform: translate3d(0, 7px, 0) scale(0.96); filter: blur(6px); }
          to   { opacity: 1; transform: translate3d(0, 0, 0) scale(1); filter: blur(0); }
        }
        @media (prefers-reduced-motion: reduce) {
          .devour-card { animation: none; }
        }
      `}</style>

      {/* Idle = only the orb. Page suggestions appear inside the panel when the
          user opens the orb; copied text raises the copy capsule instead. */}

      {/* ── Copy / selection → the orb blooms into its action capsule ── */}
      {!cardOpen && selText && (
        <div
          className={`copy-dock${dockClosing ? " is-closing" : ""}`}
          data-orb-hit
          data-copy-dock
          data-copy-source={selSource}
          data-copy-kind={selDetection.kind}
          dir="auto"
        >
          <div className="copy-dock__head">
            <span className="copy-dock__label">
              <i className="copy-dock__dot" />
              {selSource === "clipboard" ? "Copied" : "Selected"} · {selDetection.label}
            </span>
            <button
              type="button"
              className="copy-dock__close"
              aria-label="Dismiss suggestions"
              data-copy-close
              onClick={() => {
                if (dockClosing) return;
                foldDock(() => {
                  setSelDismissed(rawSelText);
                  setClipSuggest(null);
                });
              }}
            >
              <X size={13} strokeWidth={2.2} />
            </button>
          </div>
          <div className="copy-dock__snippet" dir="auto">
            “{selText.replace(/\s+/g, " ").slice(0, 150)}
            {selText.length > 150 ? "…" : ""}”
          </div>
          <div className="copy-dock__chips">
            {selChips.map((c, i) => (
              <button
                key={c.id}
                type="button"
                className="copy-chip"
                data-copy-action={c.id}
                style={{ animationDelay: `${70 + i * 28}ms` }}
                disabled={!!dockBusy || dockClosing}
                onClick={() => void runSelection(c)}
              >
                {dockBusy === c.id && <span className="copy-chip__spin" />}
                {dockBusy === c.id ? `${c.label}…` : c.label}
              </button>
            ))}
          </div>
          {splitPick === selText && (
            <div className="copy-dock__chips" data-split-row>
              {[2, 3, 4, 5, 6].map((n) => (
                <button
                  key={n}
                  type="button"
                  className="copy-chip"
                  data-split-n={n}
                  disabled={dockClosing}
                  onClick={() => pickSplit(n)}
                >
                  Split {n} way{n > 1 ? "s" : ""}
                </button>
              ))}
            </div>
          )}
          <div className="copy-dock__foot">
            {dockBusy ? "Working on it…" : splitPick === selText ? "How many people share it?" : "Pick an option, or × to go back to the orb."}
          </div>
        </div>
      )}

      {/* ── The Card & Panels ── */}
      <div className="relative mt-1.5 w-full px-3">
        {cardOpen && (
          <div data-orb-hit className="orb-panel command-surface" data-listening={dictating}>
            {/* Browser action preview / confirm gate */}
            {actPlan && (
              <div
                className="act-bar"
                data-orb-hit
                data-act-plan
                data-act-risk={actPlan.plan.risk}
              >
                <div className="act-bar__row">
                  <span className="act-bar__pulse" data-risk={actPlan.plan.risk} />
                  <span className="act-bar__summary">{actPlan.plan.summary}</span>
                </div>
                <div className="act-bar__meta">
                  {actPlan.plan.risk === "high"
                    ? actPlan.plan.riskReason || "This can pay, send or delete. Confirm first."
                    : actPlan.plan.highlighted
                      ? "Blue ring shown on the page. Running in a moment."
                      : "Running on the page in a moment."}
                </div>
                <div className="act-bar__actions">
                  <button
                    type="button"
                    className="act-btn"
                    data-act-cancel
                    onClick={() => void cancelActPlan()}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="act-btn act-btn--primary"
                    data-act-confirm
                    onClick={() => confirmActPlan(actPlan.plan.risk === "high")}
                  >
                    {actPlan.plan.risk === "high" ? "Yes, do it" : "Do it now"}
                  </button>
                </div>
              </div>
            )}
            {/* Action Tape Undo tray */}
            {showUndo && undoPlan && (
              <div
                data-undo-tray
                className="mb-2 rounded border border-rose-500/30 bg-rose-950/20 p-1.5 text-[10px]"
              >
                <div className="flex items-center justify-between text-rose-300">
                  <span className="font-semibold flex items-center gap-1">
                    <RotateCcw className="h-3 w-3" /> UNDO
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowUndo(false);
                      setUndoPlan(null);
                      pendingUndoText.current = null;
                    }}
                    className="text-[9px] text-white/45 hover:text-white"
                  >
                    Dismiss
                  </button>
                </div>
                <div className="mt-1 space-y-0.5">
                  {undoPlan.plan.steps.map((s) => (
                    <div key={s.id} className="truncate text-[9px] text-white/85">
                      • {s.label}
                    </div>
                  ))}
                  {undoPlan.plan.skipped.map((s) => (
                    <div key={s.id} className="truncate text-[9px] text-amber-300/80">
                      Skip: {s.label} — {s.reason}
                    </div>
                  ))}
                </div>
                <div className="mt-1 text-[9px] text-white/55">{undoPlan.message}</div>
                <div className="mt-1.5 flex gap-1">
                  <button
                    type="button"
                    data-undo-confirm
                    disabled={undoBusy}
                    onClick={() => void runUndoRequest(pendingUndoText.current ?? undefined, true)}
                    className="rounded bg-rose-500/25 px-2 py-0.5 text-[9px] text-rose-200 hover:bg-rose-500/40 disabled:opacity-40"
                  >
                    {undoBusy
                      ? "Undoing…"
                      : `Undo ${undoPlan.plan.steps.length} action${undoPlan.plan.steps.length === 1 ? "" : "s"}`}
                  </button>
                </div>
              </div>
            )}

            {/* Screen Reticle HUD (Feature 2) */}
            {showReticle && screenReticle && (
              <div className="mb-2 rounded border border-cyan-500/30 bg-cyan-950/20 p-1.5 text-[10px]">
                <div className="flex items-center justify-between text-cyan-300">
                  <span className="font-semibold flex items-center gap-1">
                    <Crosshair className="h-3 w-3" /> RETICLE LOCKED
                  </span>
                  <span className="text-[9px] opacity-75">
                    {Math.round((screenReticle.confidence ?? 0.9) * 100)}% CONF
                  </span>
                </div>
                <div className="mt-0.5 text-white/90 font-medium">
                  "{screenReticle.target}" ({screenReticle.role})
                </div>
                <div className="mt-1 flex gap-1">
                  <button
                    type="button"
                    onClick={runAutoPilotAction}
                    className="rounded bg-cyan-500/20 px-2 py-0.5 text-[9px] text-cyan-300 hover:bg-cyan-500/40"
                  >
                    ⚡ Auto-Pilot Action
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowReticle(false);
                      setScreenReticle(null);
                    }}
                    className="rounded px-1.5 py-0.5 text-[9px] text-white/40 hover:text-white"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            {/* Clipboard Stash Deck (Feature 3) */}
            {showStash && (
              <div className="mb-2 rounded border border-amber-500/30 bg-amber-950/20 p-1.5 text-[10px]">
                <div className="flex items-center justify-between text-amber-300">
                  <span className="font-semibold flex items-center gap-1">
                    <Layers className="h-3 w-3" /> CLIPBOARD STASH ({clipboardStash.length})
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void snagClipboard()}
                      className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[8.5px] text-amber-200 hover:bg-amber-500/40"
                      title="Snag current OS clipboard into stash"
                    >
                      + Snag
                    </button>
                    {clipboardStash.length > 0 && (
                      <button
                        type="button"
                        onClick={clearClipboardStash}
                        className="text-[8.5px] text-amber-300/60 hover:text-amber-300"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
                <div className="mt-1 max-h-[50px] space-y-0.5 overflow-y-auto no-scrollbar">
                  {clipboardStash.length === 0 ? (
                    <div className="text-[9px] text-white/40">No clips yet. Click "+ Snag" or copy anything in OS!</div>
                  ) : (
                    clipboardStash.map((clip) => (
                      <div
                        key={clip.id}
                        className="truncate rounded bg-black/30 px-1 py-0.5 text-[9px] text-white/80"
                      >
                        <span className="text-amber-400 font-bold mr-1">[{clip.kind.toUpperCase()}]</span>
                        {clip.label}
                      </div>
                    ))
                  )}
                </div>
                {clipboardStash.length > 0 && (
                  <div className="mt-1.5 flex gap-1">
                    <button
                      type="button"
                      onClick={() => void synthesizeStash("bug_report")}
                      className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[8.5px] text-amber-200 hover:bg-amber-500/40"
                    >
                      ⚡ Bug Report
                    </button>
                    <button
                      type="button"
                      onClick={() => void synthesizeStash("summary")}
                      className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[8.5px] text-amber-200 hover:bg-amber-500/40"
                    >
                      ⚡ Executive Brief
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Ghost Worker Monitor (Feature 4) */}
            {showGhost && activeGhost && (
              <div className="mb-2 rounded border border-emerald-500/30 bg-emerald-950/20 p-1.5 text-[10px]">
                <div className="flex items-center justify-between text-emerald-300">
                  <span className="font-semibold flex items-center gap-1">
                    <Bot className="h-3 w-3" /> GHOST WORKER [{activeGhost.progress}%]
                  </span>
                  <span className="text-[8.5px] text-emerald-300/80">{activeGhost.status}</span>
                </div>
                <div className="mt-0.5 text-white/90 font-medium truncate">{activeGhost.step}</div>
                {activeGhost.status === "waiting_approval" && (
                  <div className="mt-1 rounded bg-black/40 p-1 text-[9px] text-amber-300">
                    <div>{activeGhost.approvalPrompt || "Confirm checkpoint approval?"}</div>
                    <div className="mt-1 flex gap-1">
                      <button
                        type="button"
                        onClick={() => approveGhostStep(activeGhost)}
                        className="rounded bg-emerald-500/30 px-2 py-0.5 text-emerald-200 hover:bg-emerald-500/50"
                      >
                        Approve
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ── Context Leech HUD (Feature 1) ── */}
            {showLeech && (
              <div className="mb-2 rounded border border-violet-500/30 bg-violet-950/20 p-1.5 text-[10px]">
                <div className="flex items-center justify-between text-violet-300 mb-1">
                  <span className="font-semibold flex items-center gap-1">
                    <Eye className="h-3 w-3" /> CONTEXT LEECH
                  </span>
                  <div className="flex gap-1">
                    <button type="button" onClick={() => void triggerContextLeech()}
                      className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[8.5px] text-violet-200 hover:bg-violet-500/40">
                      {leechLoading ? "…" : "↻ Refresh"}
                    </button>
                    <button type="button" onClick={() => setShowLeech(false)} className="text-white/40 hover:text-white px-1">✕</button>
                  </div>
                </div>
                {!contextLeech || leechLoading ? (
                  <div className="text-white/40 text-[9px]">{leechLoading ? "Absorbing screen context…" : "Click Refresh to absorb screen"}</div>
                ) : (
                  <div className="max-h-[160px] overflow-y-auto pr-1 select-text" style={{ scrollbarWidth: "thin", scrollbarColor: "rgba(168,85,247,0.4) transparent" }}>
                    {contextLeech.meetingTopic && (
                      <div className="text-violet-200 font-semibold mb-1 text-[9.5px]">📌 {contextLeech.meetingTopic}</div>
                    )}
                    {contextLeech.tacticalBullets.length > 0 && (
                      <div className="mb-1.5">
                        <div className="text-violet-400/80 text-[8px] font-bold uppercase tracking-wider mb-0.5">INTEL</div>
                        {contextLeech.tacticalBullets.map((b, i) => (
                          <div key={i} className="text-white/85 text-[9px] leading-[1.4] mb-0.5">• {b}</div>
                        ))}
                      </div>
                    )}
                    {contextLeech.factChecks.length > 0 && (
                      <div className="mb-1.5">
                        <div className="text-amber-400/80 text-[8px] font-bold uppercase tracking-wider mb-0.5">FACTS</div>
                        {contextLeech.factChecks.map((f, i) => (
                          <div key={i} className="text-amber-200/80 text-[9px] leading-[1.4] mb-0.5">✓ {f}</div>
                        ))}
                      </div>
                    )}
                    {contextLeech.suggestedQuestions.length > 0 && (
                      <div>
                        <div className="text-cyan-400/80 text-[8px] font-bold uppercase tracking-wider mb-0.5">ASK</div>
                        {contextLeech.suggestedQuestions.map((q, i) => (
                          <div key={i}
                            className="text-cyan-300/80 text-[9px] leading-[1.4] cursor-pointer hover:text-cyan-200 mb-0.5"
                            onClick={() => useJarvisStore.getState().queueCommand(q)}>
                            → {q}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* ── Ghost Copilot HUD (Feature 3) ── */}
            {showCopilot && (
              <div className="mb-2 rounded border border-orange-500/30 bg-orange-950/20 p-1.5 text-[10px]">
                <div className="flex items-center justify-between text-orange-300 mb-1">
                  <span className="font-semibold flex items-center gap-1">
                    <Bug className="h-3 w-3" /> GHOST COPILOT
                  </span>
                  <button type="button" onClick={() => { setShowCopilot(false); setGhostCopilot(null); }}
                    className="text-white/40 hover:text-white px-1">✕</button>
                </div>
                {!ghostCopilot ? (
                  <form onSubmit={(e) => { e.preventDefault(); void triggerGhostCopilot(); }} className="flex flex-col gap-1">
                    <input
                      ref={copilotInputRef}
                      value={copilotInput}
                      onChange={(e) => setCopilotInput(e.target.value)}
                      placeholder="Paste error trace or describe bug…"
                      className="w-full rounded bg-black/40 px-1.5 py-1 text-[9.5px] text-white/80 outline-none placeholder:text-white/30"
                    />
                    <button type="submit" disabled={copilotLoading}
                      className="self-start rounded bg-orange-500/20 px-2 py-0.5 text-[8.5px] text-orange-200 hover:bg-orange-500/40 disabled:opacity-50">
                      {copilotLoading ? "Analyzing…" : "⚡ Diagnose"}
                    </button>
                  </form>
                ) : (
                  <>
                    <div className="text-orange-200 font-semibold mb-0.5 truncate">
                      🐛 {ghostCopilot.errorSummary}
                    </div>
                    <div className="text-white/70 text-[9px] mb-0.5">
                      📄 {ghostCopilot.file}{ghostCopilot.line ? `:${ghostCopilot.line}` : ""}
                    </div>
                    {ghostCopilot.explanation && (
                      <div className="text-white/80 text-[9px] mb-1 max-h-[48px] overflow-y-auto no-scrollbar">
                        {ghostCopilot.explanation}
                      </div>
                    )}
                    <div className="flex gap-1 mt-1">
                      {ghostCopilot.active && (
                        <button type="button" onClick={() => void applyGhostCopilotFix()}
                          className="rounded bg-orange-500/30 px-2 py-0.5 text-[8.5px] text-orange-200 hover:bg-orange-500/50">
                          ⚡ Apply Fix (.bak)
                        </button>
                      )}
                      <button type="button" onClick={() => { setGhostCopilot(null); setCopilotInput(""); }}
                        className="rounded px-1.5 py-0.5 text-[8.5px] text-white/40 hover:text-white">
                        Re-diagnose
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* ── Omni-Query HUD (Feature 4) ── */}
            {showOmni && (
              <div className="mb-2 rounded border border-sky-500/30 bg-sky-950/20 p-1.5 text-[10px]">
                <div className="flex items-center justify-between text-sky-300 mb-1">
                  <span className="font-semibold flex items-center gap-1">
                    <Search className="h-3 w-3" /> OMNI-QUERY
                  </span>
                  <button type="button" onClick={() => setShowOmni(false)} className="text-white/40 hover:text-white px-1">✕</button>
                </div>
                <form onSubmit={(e) => { e.preventDefault(); void runOmniSearch(); }} className="flex gap-1 mb-1">
                  <input
                    ref={omniInputRef}
                    value={omniInput}
                    onChange={(e) => setOmniInput(e.target.value)}
                    placeholder="screenshots from yesterday, .py files…"
                    className="flex-1 min-w-0 rounded bg-black/40 px-1.5 py-1 text-[9.5px] text-white/80 outline-none placeholder:text-white/30"
                  />
                  <button type="submit" disabled={omniLoading}
                    className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[8.5px] text-sky-200 hover:bg-sky-500/40 disabled:opacity-50">
                    {omniLoading ? "…" : "Go"}
                  </button>
                </form>
                {omniQuery && (
                  <>
                    <div className="text-white/50 text-[8.5px] mb-0.5">{omniQuery.totalFound} file(s) · {omniQuery.scannedPath}</div>
                    <div className="max-h-[72px] overflow-y-auto no-scrollbar space-y-0.5">
                      {omniQuery.files.length === 0 ? (
                        <div className="text-white/30 text-[9px]">No files found for this query</div>
                      ) : (
                        omniQuery.files.slice(0, 10).map((f, i) => (
                          <div key={i}
                            className="flex items-center gap-1 rounded bg-black/30 px-1 py-0.5 cursor-pointer hover:bg-sky-900/30 group"
                            onClick={() => void openOmniFile(f.path)}
                            title={f.path}
                          >
                            <FolderOpen className="h-2.5 w-2.5 text-sky-400 shrink-0" />
                            <span className="flex-1 truncate text-[9px] text-white/80 group-hover:text-sky-200">{f.name}</span>
                            <span className="text-[8px] text-white/30 shrink-0">{f.size}</span>
                          </div>
                        ))
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* ── Self-Healing Env HUD (Feature 6) ── */}
            {showEnvHeal && (
              <div className="mb-2 rounded border border-green-500/30 bg-green-950/20 p-1.5 text-[10px]">
                <div className="flex items-center justify-between text-green-300 mb-1">
                  <span className="font-semibold flex items-center gap-1">
                    <Zap className="h-3 w-3" /> ENV DOCTOR
                  </span>
                  <div className="flex gap-1">
                    <button type="button" onClick={() => void scanEnvHealth()}
                      className="rounded bg-green-500/20 px-1.5 py-0.5 text-[8.5px] text-green-200 hover:bg-green-500/40">
                      {envHealLoading ? "…" : "↻ Rescan"}
                    </button>
                    <button type="button" onClick={() => setShowEnvHeal(false)} className="text-white/40 hover:text-white px-1">✕</button>
                  </div>
                </div>
                {!envHealth || envHealLoading ? (
                  <div className="text-white/40 text-[9px]">{envHealLoading ? "Scanning environment…" : "Click Rescan"}</div>
                ) : envHealth.healthy ? (
                  <div className="text-green-300 text-[9px]">✓ All dev ports clear, no locks detected</div>
                ) : (
                  <div className="space-y-0.5 max-h-[80px] overflow-y-auto no-scrollbar">
                    {envHealth.issues.map((issue) => (
                      <div key={issue.id} className="flex items-center gap-1 rounded bg-black/30 px-1 py-0.5">
                        <AlertTriangle className="h-2.5 w-2.5 text-red-400 shrink-0" />
                        <span className="flex-1 truncate text-[9px] text-white/80">{issue.description}</span>
                        <button
                          type="button"
                          disabled={healingId === issue.id}
                          onClick={() => void healEnvIssue(issue)}
                          className="shrink-0 rounded bg-green-500/30 px-1.5 py-0.5 text-[7.5px] text-green-200 hover:bg-green-500/50 disabled:opacity-50"
                        >
                          {healingId === issue.id ? "…" : "⚡ Fix"}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ── Feature burst — one tap from the composer, out of the orb ── */}
            {showFeatures && (<section className="orbit-tools">
              <header><span>Continuity</span><i/></header>
              <div className="device-tools" data-orb-hit>
                {(["spatial","keyboard"] as const).map((key,index)=>(
                  <button type="button" key={key} data-chip={key} onClick={async()=>{
                    const opened=await window.jarvisOrb?.island?.("open",key).catch(()=>null);
                    if(!opened||("ok" in opened&&!opened.ok))return notify("Can't open Continuity. Start the laptop service and retry.");
                    setShowFeatures(false);
                  }}>
                    {index ? <Keyboard/> : <SendToBack/>}
                    <span>{index ? "Universal Keyboard" : "Spatial Drop"}</span>
                  </button>
                ))}
              </div>
              <div
                data-orb-hit
                className="feature-burst"
              >
                {([
                  {
                    key: "undo",
                    title: undoLatest ? `Undo: ${undoLatest.label}` : "Nothing to undo",
                    icon: <RotateCcw className="h-3 w-3" />,
                    active: showUndo,
                    activeClass: "bg-rose-500/25 text-rose-300 border-rose-400/30",
                    idleClass: "hover:text-rose-300",
                    badge: undoLatest ? 1 : 0,
                    badgeClass: "bg-rose-400 text-black",
                    pulse: undoBusy,
                    run: () => void runUndoRequest(),
                  },
                  {
                    key: "reticle",
                    title: "Target Screen Reticle (Element Auto-Pilot)",
                    icon: <Crosshair className="h-3 w-3" />,
                    active: !!screenReticle?.active,
                    activeClass: "bg-cyan-500/25 text-cyan-300 border-cyan-400/30",
                    idleClass: "hover:text-cyan-300",
                    run: () => void toggleReticle(),
                  },
                  {
                    key: "stash",
                    title: "Clipboard Magic Stash",
                    icon: <Layers className="h-3 w-3" />,
                    active: showStash,
                    activeClass: "bg-amber-500/25 text-amber-300 border-amber-400/30",
                    idleClass: "hover:text-amber-300",
                    badge: clipboardStash.length,
                    badgeClass: "bg-amber-400 text-black",
                    run: () => setShowStash((v) => !v),
                  },
                  {
                    key: "ghost",
                    title: "Autonomous Ghost Worker",
                    icon: <Bot className="h-3 w-3" />,
                    active: !!activeGhost,
                    activeClass: "bg-emerald-500/25 text-emerald-300 border-emerald-400/30 animate-pulse",
                    idleClass: "hover:text-emerald-300",
                    run: () => {
                      if (activeGhost) {
                        setShowGhost((v) => !v);
                        return;
                      }
                      if (!draft.trim()) {
                        setInputOpen(true);
                        setDraft("/ghost ");
                        notify("Type Ghost mission & press Enter");
                        setTimeout(() => inputRef.current?.focus(), 80);
                        return;
                      }
                      void launchGhostWorker();
                    },
                  },
                  {
                    key: "circle",
                    title: "Circle-to-Act Screen Teleportation",
                    icon: <CircleDot className="h-3 w-3" />,
                    active: showCircle,
                    activeClass: "bg-purple-500/25 text-purple-300 border-purple-400/30",
                    idleClass: "hover:text-purple-300",
                    run: () => {
                      if (!draft.trim()) {
                        setInputOpen(true);
                        setDraft("/act ");
                        notify("Type screen instruction & press Enter (or leave blank to inspect)");
                        setTimeout(() => inputRef.current?.focus(), 80);
                        return;
                      }
                      void triggerCircleAct();
                    },
                  },
                  {
                    key: "leech",
                    title: "Context Leech: absorb screen & get tactical notes (/leech)",
                    icon: <Eye className="h-3 w-3" />,
                    active: showLeech && !!contextLeech,
                    activeClass: "bg-violet-500/25 text-violet-300 border-violet-400/30",
                    idleClass: "hover:text-violet-300",
                    pulse: leechLoading,
                    run: () => void triggerContextLeech(),
                  },
                  {
                    key: "copilot",
                    title: "Ghost Copilot: paste an error trace → get an AI patch (/copilot)",
                    icon: <Bug className="h-3 w-3" />,
                    active: showCopilot,
                    activeClass: "bg-orange-500/25 text-orange-300 border-orange-400/30",
                    idleClass: "hover:text-orange-300",
                    pulse: copilotLoading,
                    run: () => {
                      setShowCopilot((v) => !v);
                      setTimeout(() => copilotInputRef.current?.focus(), 80);
                    },
                  },
                  {
                    key: "omni",
                    title: "Omni-Query: search any file in natural language (/omni)",
                    icon: <Search className="h-3 w-3" />,
                    active: showOmni,
                    activeClass: "bg-sky-500/25 text-sky-300 border-sky-400/30",
                    idleClass: "hover:text-sky-300",
                    pulse: omniLoading,
                    run: () => {
                      setShowOmni((v) => !v);
                      setTimeout(() => omniInputRef.current?.focus(), 80);
                    },
                  },
                  {
                    key: "heal",
                    title: "Self-Healing Env: scan & fix port collisions, git locks (/heal)",
                    icon: <Zap className="h-3 w-3" />,
                    active: showEnvHeal,
                    activeClass: "bg-green-500/25 text-green-300 border-green-400/30",
                    idleClass: "hover:text-green-300",
                    pulse: envHealLoading,
                    badge: envHealth && !envHealth.healthy ? envHealth.issues.length : 0,
                    badgeClass: "bg-red-500 text-white",
                    run: () => void scanEnvHealth(),
                  },
                  {
                    key: "upload",
                    title: "Upload a file to File Explorer (rename / delete / move)",
                    icon: <Upload className="h-3 w-3" />,
                    active: !!stagedFile,
                    activeClass: "bg-emerald-500/25 text-emerald-300 border-emerald-400/30",
                    idleClass: "hover:text-emerald-300",
                    pulse: orbUploading,
                    run: () => orbFileInputRef.current?.click(),
                  },
                  ...(messages.length > 0 || bubbleText
                    ? [
                        {
                          key: "clear",
                          title: "Clear Conversation",
                          icon: <Trash2 className="h-3 w-3" />,
                          active: false,
                          activeClass: "",
                          idleClass: "hover:text-rose-400",
                          run: handleClearConvo,
                        },
                      ]
                    : []),
                ] as FeatureChip[]).map((f, i) => (
                  <button
                    key={f.key}
                    type="button"
                    data-chip={f.key}
                    onClick={() => {
                      f.run();
                      // A tray that just opened needs the room; give it back.
                      if (f.key !== "upload") setShowFeatures(false);
                    }}
                    title={f.title}
                    style={{ animationDelay: `${Math.floor(i / 2) * 24}ms` }}
                    className={`feature-chip relative flex h-5 items-center justify-center rounded border text-white/45 transition-colors ${
                      f.active
                        ? f.activeClass
                        : `border-white/[0.05] bg-white/[0.02] ${f.idleClass}`
                    } ${f.pulse ? "animate-pulse" : ""}`}
                  >
                    {f.icon}
                    <span>{({undo:"Undo",reticle:"Target control",stash:"Clipboard",ghost:"Background task",circle:"Circle to act",leech:"Screen notes",copilot:"Debug an error",omni:"Find files",heal:"Diagnostics",upload:"Add a file",clear:"Clear chat"} as Record<string,string>)[f.key] || f.title}</span>
                    {!!f.badge && (
                      <span
                        className={`absolute -top-1 -right-1 flex h-2.5 w-2.5 items-center justify-center rounded-full text-[6.5px] font-bold ${f.badgeClass}`}
                      >
                        {f.badge}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </section>)}

            {/* Hidden file input for the Upload chip */}
            <input
              ref={orbFileInputRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files[0]) {
                  void handleOrbFileUpload(e.target.files[0]);
                  e.target.value = "";
                }
              }}
            />

            {/* Conversation content */}            {content && !showFeatures && (
              <div className="command-answer">
                <div className="command-heading">
                  <span className="command-name">
                    JARVIS
                  </span>
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => void copyReply(historyView?.content || bubbleText)}
                      disabled={!(historyView?.content || bubbleText)}
                      className="flex items-center gap-0.5 rounded px-1 py-0.5 text-[8px] text-white/40 transition-colors hover:bg-cyan-500/10 hover:text-cyan-300 disabled:opacity-30"
                      title="Copy this reply to the clipboard"
                      data-orb-copy
                    >
                      {copied ? (
                        <Check className="h-2.5 w-2.5 text-emerald-300" />
                      ) : (
                        <Copy className="h-2.5 w-2.5" />
                      )}
                      <span>{copied ? "Copied" : "Copy"}</span>
                    </button>
                    {insertPayload && !actPlan && (
                      <button
                        type="button"
                        onClick={() => void insertBack()}
                        disabled={insertBusy}
                        className="flex items-center gap-0.5 rounded px-1 py-0.5 text-[8px] text-white/40 transition-colors hover:bg-cyan-500/10 hover:text-cyan-300 disabled:opacity-30"
                        title="Put the result back where you copied it from"
                        data-orb-insert
                      >
                        <SendToBack className="h-2.5 w-2.5" />
                        <span>{insertBusy ? "Inserting…" : "Insert back"}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setShowHistory((v) => !v);
                        setHistoryView(null);
                      }}
                      className={`flex items-center gap-0.5 rounded px-1 py-0.5 text-[8px] transition-colors ${
                        showHistory
                          ? "bg-cyan-500/20 text-cyan-300"
                          : "text-white/40 hover:bg-white/5 hover:text-white/80"
                      }`}
                      title="Search this conversation"
                      data-orb-history
                    >
                      <History className="h-2.5 w-2.5" />
                      <span>History</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleClearConvo}
                      className="flex items-center gap-0.5 rounded px-1 py-0.5 text-[8px] text-white/40 hover:text-rose-300 hover:bg-rose-500/10 transition-colors"
                      title="Clear conversation"
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                      <span>Clear</span>
                    </button>
                  </div>
                </div>

                {historyView && !showHistory && (
                  <button
                    type="button"
                    onClick={() => setHistoryView(null)}
                    className="mb-1 flex items-center gap-0.5 self-start rounded bg-white/5 px-1.5 py-0.5 text-[8px] text-cyan-300/80 transition-colors hover:bg-white/10"
                  >
                    ← Back to the latest reply
                  </button>
                )}

                {showHistory ? (
                  <div data-orb-hit className="mb-1">
                    <input
                      value={historyQuery}
                      onChange={(e) => setHistoryQuery(e.target.value)}
                      placeholder="Search this conversation…"
                      autoFocus
                      className="mb-1 w-full rounded border border-white/10 bg-black/40 px-1.5 py-1 text-[10px] text-white/90 outline-none placeholder:text-white/25 focus:border-cyan-400/40"
                    />
                    <div className="no-scrollbar max-h-[128px] overflow-y-auto">
                      {historyHits.length === 0 ? (
                        <div className="px-1 py-2 text-[9.5px] text-white/35">
                          {messages.length ? "Nothing matches that." : "No conversation yet."}
                        </div>
                      ) : (
                        historyHits.map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => {
                              setHistoryView(m);
                              setShowHistory(false);
                              setBubbleOpen(true);
                            }}
                            className={`mb-0.5 flex w-full flex-col items-start gap-0.5 rounded px-1.5 py-1 text-left transition-colors hover:bg-cyan-500/10 ${
                              historyView?.id === m.id ? "bg-cyan-500/15" : "bg-white/[0.02]"
                            }`}
                          >
                            <span className="flex w-full items-center justify-between text-[7.5px] uppercase tracking-wider">
                              <span className={m.role === "user" ? "text-cyan-300/70" : "text-emerald-300/70"}>
                                {m.role === "user" ? "You" : "JARVIS"}
                              </span>
                              <span className="text-white/25">
                                {new Date(m.timestamp).toLocaleTimeString([], {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </span>
                            </span>
                            <span className="line-clamp-2 text-[9.5px] leading-snug text-white/75">
                              {m.content.replace(/\s+/g, " ").slice(0, 160)}
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                ) : (
                  /* The reply must be selectable: it is often a list of steps or
                     a file path the user wants to copy somewhere else. It also
                     needs data-orb-hit — the orb window is click-through until
                     the element under the cursor carries it, so without that
                     attribute mouse-down is forwarded to the app behind and
                     nothing can be selected. */
                  <div
                    data-orb-selectable
                    data-orb-hit
                    data-orb-reply-count={messages.filter((m) => m.role === "assistant").length}
                    className={`no-scrollbar overflow-y-auto text-[11px] leading-[1.55] text-white/[0.82] whitespace-pre-wrap select-text cursor-text ${
                      showFeatures ? "max-h-[88px]" : "max-h-[140px]"
                    }`}
                  >
                    {content}
                  </div>
                )}
              </div>
            )}

            {voiceMenu&&<div className="voice-options" role="radiogroup" aria-label="Voice mode">
              {["Tap","Hey Jarvis","Open mic"].map((label,index)=>{
                const active=index===0?!handsFree:handsFree&&wakeRequired===(index===1)
                return <button type="button" key={label} role="radio" aria-checked={active}
                  title={["Listen once when tapped","Listen for Jarvis before a command","Send each spoken command without a wake word"][index]}
                  onClick={()=>{
                    stopDictation()
                    if(index){
                      wakeGate.current=index===1;setWakeRequired(index===1)
                      continuous.current=true;setHandsFree(true);scheduleNext(0)
                    }
                    setVoiceMenu(false)
                  }}>{label}</button>
              })}
            </div>}
            {/* Always-visible Undo button for the newest reversible action */}
            {undoLatest && !showUndo && !showFeatures && (
              <div className="command-undo">
                <span className="flex min-w-0 items-center gap-1 text-rose-200/85">
                  <RotateCcw className="h-2.5 w-2.5 shrink-0" />
                  <select aria-label="Choose an action to undo" className="min-w-0 max-w-full truncate bg-transparent text-[10px]" value={undoLatest.id} title={undoLatest.label} onChange={e=>setUndoSelection(e.target.value)}>
                    {undoItems.map(item=><option key={item.id} value={item.id} className="bg-zinc-950 text-white">{item.label} · {new Date(item.at).toLocaleTimeString()}</option>)}
                  </select>
                </span>
                <button
                  type="button"
                  data-orb-undo
                  disabled={undoBusy}
                  onClick={() => void runUndoRequest()}
                  title={`Undo: ${undoLatest.label}`}
                  className="shrink-0 rounded bg-rose-500/25 px-1.5 py-0.5 text-[8.5px] font-medium text-rose-100 hover:bg-rose-500/40 disabled:opacity-40"
                >
                  {undoBusy ? "Undoing…" : "Undo"}
                </button>
              </div>
            )}

            {/* Staged File Banner for File Explorer Control */}
            {stagedFile && (
              <div className="mb-1.5 flex items-center justify-between rounded bg-emerald-950/70 border border-emerald-500/40 px-2 py-1 text-[9px] text-emerald-300">
                <div className="flex items-center gap-1.5 min-w-0">
                  <FileText className="h-3 w-3 text-emerald-400 shrink-0" />
                  <span className="truncate font-mono font-medium">{stagedFile.name}</span>
                  <span className="text-emerald-400/60 font-mono">({stagedFile.size})</span>
                </div>
                <button
                  type="button"
                  onClick={() => useJarvisStore.getState().setStagedFile(null)}
                  className="ml-1 text-emerald-400/60 hover:text-white transition-colors"
                  title="Clear staged file"
                >
                  ✕
                </button>
              </div>
            )}

            {/* Page suggestions / selection actions inside the open panel */}
            {!showFeatures && !actPlan && state !== "thinking" && state !== "listening" &&
              (selText || (awareness.attached && awareness.suggestions.length > 0)) && (
                <div className="orb-suggest" data-orb-hit>
                  {selText ? (
                    <>
                      <span className="orb-suggest__label">
                        {selSource === "clipboard" ? "Copied" : "Selected"}
                      </span>
                      {selChips.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          className="orb-suggest__chip"
                          data-copy-action={c.id}
                          disabled={!!dockBusy}
                          onClick={() => void runSelection(c)}
                        >
                          {dockBusy === c.id ? `${c.label}…` : c.label}
                        </button>
                      ))}
                    </>
                  ) : (
                    <>
                      <span className="orb-suggest__label">On this page</span>
                      {awareness.suggestions.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          className="orb-suggest__chip"
                          onClick={() => onSuggestion(s)}
                        >
                          {s.label}
                        </button>
                      ))}
                    </>
                  )}
                </div>
              )}

            {/* Input Composer — also stays up while the feature burst is open,
                so the sparkle button never disappears from under the pointer. */}
            {(inputOpen || bubbleOpen || showFeatures) && (
              <form
                onSubmit={submit}
                className="command-line"
              >
                <input
                  ref={inputRef}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      if (!e.repeat) e.currentTarget.form?.requestSubmit();
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      if (actPlanRef.current) {
                        void cancelActPlan();
                        return;
                      }
                      setComposerDismissed(true);
                      setInputOpen(false);
                      setBubbleOpen(false);
                      setShowFeatures(false);
                      setShowHistory(false);
                      setHistoryView(null);
                    }
                  }}
                  placeholder={stagedFile?"Ask about this file":bubbleText?"Ask a follow-up…":"Ask Jarvis…"}
                  className="min-w-0 flex-1 bg-transparent px-0.5 text-[11px] text-white/90 outline-none placeholder:text-white/[0.28]"
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="button"
                  onClick={() => {setVoiceMenu(false);setShowFeatures((v) => !v)}}
                  className={`shrink-0 rounded-full p-1 transition-colors ${
                    showFeatures ? "bg-cyan-500/20 text-cyan-300" : "text-white/40 hover:text-cyan-300"
                  }`}
                  aria-expanded={showFeatures}
                  title="Features"
                >
                  <Plus size={17} style={{transform:showFeatures?"rotate(45deg)":"none"}}/>
                </button>
                <button
                  type="button"
                  className="command-mode"
                  data-active={handsFree||dictating}
                  aria-expanded={voiceMenu}
                  onClick={()=>{setShowFeatures(false);setVoiceMenu(v=>!v)}}
                  title="Voice mode"
                  aria-label="Voice mode"
                >
                  <SlidersHorizontal size={16}/>
                </button>
                <button
                  type="submit"
                  disabled={!draft.trim()}
                  className="shrink-0 rounded-full p-1 text-white/70 transition-colors hover:text-white disabled:opacity-20"
                  title="Send"
                >
                  <ArrowUp size={16} strokeWidth={2.4}/>
                </button>
              </form>
            )}
          </div>
        )}
      </div>
      <style>{`
        /* The orb is a desktop companion; Next's dev badge must not sit on it. */
        nextjs-portal { display: none !important; }
        /* Copy panel — same surface, border, radius and type as the normal orb
           panel, with a plain fade/slide in and simple flat option pills. */
        .copy-dock {
          position: absolute;
          top: 12px;
          left: 12px;
          width: 348px;
          z-index: 40;
          padding: 11px 12px 9px;
          border-radius: 25px;
          border: 1px solid transparent;
          overflow: hidden;
          color: #ececf0;
          background:
            radial-gradient(ellipse at 9% -35%, #333944, transparent 76%) padding-box,
            linear-gradient(145deg, #17181c, #101115) padding-box,
            linear-gradient(155deg, #828995, #393b45 33%, #292a30 75%, #555962) border-box;
          box-shadow: inset 0 1px 1px #ffffff12, 0 12px 26px -16px #000c;
          font-family: "Segoe UI Variable", "Segoe UI", system-ui, sans-serif;
          transform-origin: 50% 0;
          animation: panel-flight 0.38s cubic-bezier(0.18, 0.88, 0.18, 1) both;
        }
        .copy-dock.is-closing {
          animation: dock-out 0.2s ease-in both;
          pointer-events: none;
        }
        .copy-dock__head {
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
          margin: 1px 2px 5px 3px;
        }
        .copy-dock__label {
          display: flex; align-items: center; gap: 7px; min-width: 0;
          font-size: 10px; letter-spacing: 0.16em; font-weight: 600; text-transform: uppercase;
          color: #d6d9e0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .copy-dock__dot {
          flex: none; width: 5px; height: 5px; border-radius: 50%;
          background: #b0dbd4; box-shadow: 0 0 8px #76e7cc60;
        }
        .copy-dock__close {
          flex: none; display: grid; place-items: center; width: 25px; height: 25px;
          border-radius: 8px; border: 0; background: transparent; color: #a4a6ad;
          transition: background 0.18s ease, color 0.18s ease, transform 0.15s ease;
        }
        .copy-dock__close:hover { background: rgba(255,255,255,0.09); color: #fff; }
        .copy-dock__close:active { transform: scale(0.94); }
        .copy-dock__snippet {
          margin: 0 3px 9px; font-size: 12.5px; line-height: 1.5; color: #ececf0;
          display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
        }
        .copy-dock__chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 2px; }
        .copy-chip {
          display: inline-flex; align-items: center; gap: 5px; padding: 6px 12px; border-radius: 999px;
          font-size: 11px; font-weight: 600; letter-spacing: 0.01em;
          color: rgba(255,255,255,0.86); background: rgba(255,255,255,0.07);
          border: 1px solid rgba(255,255,255,0.11);
          transition: background 0.18s ease, border-color 0.18s ease, color 0.18s ease, transform 0.15s ease;
          animation: chip-fade 0.22s ease both;
        }
        .copy-chip:hover:not(:disabled) {
          background: rgba(124,214,255,0.16); border-color: rgba(141,227,255,0.4); color: #fff;
        }
        .copy-chip:active:not(:disabled) { transform: scale(0.97); }
        .copy-chip:disabled { opacity: 0.55; cursor: default; }
        .copy-chip__spin {
          width: 9px; height: 9px; border-radius: 999px; border: 1.5px solid rgba(190,220,240,0.3);
          border-top-color: #dff1ff; animation: copy-spin 0.7s linear infinite;
        }
        .copy-dock__foot {
          margin: 8px 3px 1px; font-size: 9px; letter-spacing: 0.03em; color: rgba(255,255,255,0.32);
        }
        @keyframes dock-out {
          from { opacity: 1; transform: none; }
          to { opacity: 0; transform: translateY(-6px) scale(0.97); }
        }
        @keyframes chip-fade {
          from { opacity: 0; transform: translateY(4px); }
          to { opacity: 1; transform: none; }
        }
        @keyframes chip-in { from { opacity: 0; transform: translateY(7px) scale(0.84); filter: blur(4px); } to { opacity: 1; transform: none; filter: blur(0); } }
        @keyframes copy-spin { to { transform: rotate(360deg); } }
        .aware-dock {
          position: absolute; left: 12px; width: 348px; top: 84px; z-index: 30;
          padding: 10px 11px 11px; border-radius: 22px;
          background: linear-gradient(160deg, rgba(18,28,40,0.86), rgba(6,11,18,0.92));
          border: 1px solid rgba(150,225,255,0.16);
          box-shadow: 0 16px 36px -12px rgba(0,0,0,0.85), 0 1px 0 rgba(255,255,255,0.08) inset;
          backdrop-filter: blur(18px) saturate(140%);
          animation: aware-in 460ms cubic-bezier(0.22,1,0.36,1) both;
        }
        .aware-dock__head { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }
        .aware-dock__dot { width: 5px; height: 5px; border-radius: 999px; background: #6ee7a8; box-shadow: 0 0 7px rgba(110,231,168,0.8); flex: none; }
        .aware-dock__title { flex: 1; min-width: 0; font-size: 9px; letter-spacing: 0.04em; color: rgba(255,255,255,0.62); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .aware-dock__tabs { flex: none; font-size: 8px; padding: 1px 6px; border-radius: 999px; color: rgba(159,228,255,0.85); background: rgba(10,132,255,0.16); border: 1px solid rgba(141,227,255,0.2); }
        .aware-dock__chips { display: flex; flex-wrap: wrap; gap: 5px; }
        .aware-chip {
          padding: 4px 9px; border-radius: 999px; font-size: 9.5px; font-weight: 600;
          color: rgba(255,255,255,0.86); background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.1);
          transition: transform .2s cubic-bezier(0.22,1,0.36,1), background .18s ease, border-color .18s ease;
          animation: chip-in 360ms cubic-bezier(0.22,1,0.36,1) both;
          white-space: nowrap;
        }
        .aware-chip:hover { background: rgba(124,214,255,0.16); border-color: rgba(141,227,255,0.38); transform: translateY(-1px); }
        .aware-chip:active { transform: scale(0.95); }
        .aware-dock {
          background:
            radial-gradient(ellipse at 12% -22%, rgba(96,112,140,0.5), transparent 60%) padding-box,
            linear-gradient(160deg, #1a1c22, #0b0c10 72%, #13141a) padding-box,
            linear-gradient(145deg, #b9c1cf, #454853 27%, #282a32 72%, #737782) border-box;
          border: 1px solid transparent;
          box-shadow: inset 0 1px 1px rgba(255,255,255,0.12), 0 16px 34px -14px rgba(0,0,0,0.92);
          font-family: "Segoe UI Variable", "Segoe UI", system-ui, sans-serif;
        }
        @keyframes aware-in { from { opacity: 0; transform: translateY(-14px) scale(0.86); filter: blur(9px); } to { opacity: 1; transform: none; filter: blur(0); } }
        .act-bar {
          margin-bottom: 8px; padding: 9px 10px 8px; border-radius: 14px;
          background: linear-gradient(160deg, rgba(17,30,44,0.94), rgba(8,14,22,0.96));
          border: 1px solid rgba(141,227,255,0.26);
          box-shadow: 0 10px 26px -12px rgba(0,0,0,0.8);
          animation: chip-in 300ms cubic-bezier(0.22,1,0.36,1) both;
        }
        .act-bar[data-act-risk="high"] { border-color: rgba(255,159,10,0.45); background: linear-gradient(160deg, rgba(44,28,10,0.94), rgba(20,11,5,0.96)); }
        .act-bar__row { display: flex; align-items: center; gap: 7px; }
        .act-bar__pulse { width: 6px; height: 6px; border-radius: 999px; background: #0a84ff; box-shadow: 0 0 0 0 rgba(10,132,255,0.6); animation: act-pulse 1.5s ease-out infinite; flex: none; }
        .act-bar__pulse[data-risk="high"] { background: #ff9f0a; animation-name: act-pulse-warn; }
        @keyframes act-pulse { 0% { box-shadow: 0 0 0 0 rgba(10,132,255,0.55); } 100% { box-shadow: 0 0 0 9px rgba(10,132,255,0); } }
        @keyframes act-pulse-warn { 0% { box-shadow: 0 0 0 0 rgba(255,159,10,0.55); } 100% { box-shadow: 0 0 0 9px rgba(255,159,10,0); } }
        .act-bar__summary { font-size: 10.5px; font-weight: 600; color: rgba(255,255,255,0.92); line-height: 1.35; }
        .act-bar__meta { margin: 4px 0 7px 13px; font-size: 8.5px; line-height: 1.4; color: rgba(255,255,255,0.48); }
        .act-bar__actions { display: flex; justify-content: flex-end; gap: 6px; }
        .act-btn { padding: 4px 10px; border-radius: 999px; font-size: 9px; font-weight: 600; color: rgba(255,255,255,0.72); background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.1); transition: background .18s ease, transform .18s ease, color .18s ease; }
        .act-btn:hover { background: rgba(255,255,255,0.14); color: #fff; }
        .act-btn:active { transform: scale(0.96); }
        .act-btn--primary { color: #fff; background: rgba(10,132,255,0.75); border-color: rgba(141,227,255,0.4); }
        .act-btn--primary:hover { background: rgba(10,132,255,0.95); }
        .act-bar[data-act-risk="high"] .act-btn--primary { background: rgba(255,159,10,0.82); border-color: rgba(255,190,90,0.5); }
        .orb-suggest { display: flex; align-items: center; gap: 5px; flex-wrap: nowrap; overflow-x: auto; margin: 2px 0 6px; padding: 1px 0; scrollbar-width: none; }
        .orb-suggest::-webkit-scrollbar { display: none; }
        .orb-suggest__label { flex: none; font-size: 7.5px; letter-spacing: 0.12em; text-transform: uppercase; color: rgba(159,228,255,0.6); margin-right: 2px; }
        .orb-suggest__chip { flex: none; padding: 3px 8px; border-radius: 999px; font-size: 8.5px; font-weight: 600; color: rgba(255,255,255,0.82); background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.1); transition: background .18s ease, transform .18s ease, border-color .18s ease; }
        .orb-suggest__chip:hover:not(:disabled) { background: rgba(124,214,255,0.16); border-color: rgba(141,227,255,0.38); transform: translateY(-1px); }
        .orb-suggest__chip:disabled { opacity: .55; }
        @media (prefers-reduced-motion: reduce) {
          .copy-dock, .copy-dock.is-closing, .copy-chip, .orbit-tools, .act-bar { animation: none !important; }
          .copy-chip, .act-btn, .copy-dock__close { transition: none !important; }
          .act-bar__pulse { animation: none; }
        }
      `}</style>
      {buildInfo && (
        <div
          className="pointer-events-none absolute bottom-1 left-2 z-10 font-mono text-[7px] tracking-wide text-white/25"
          title={`mode=${buildInfo.mode} build=${buildInfo.buildId} commit=${buildInfo.commit} dirty=${buildInfo.dirty}`}
        >
          {buildInfo.mode === "production" ? "prod" : "dev"} · {buildInfo.commit}{buildInfo.dirty ? "*" : ""} · {buildInfo.distDir}
        </div>
      )}
    </main>
  );
}
