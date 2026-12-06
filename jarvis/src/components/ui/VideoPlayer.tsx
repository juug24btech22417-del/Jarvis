"use client";

import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X, Play, Maximize2, Minimize2 } from "lucide-react";
import { useJarvisStore } from "@/store/jarvis.store";

const STORAGE_KEY = "jarvis.videoPlayer.layout";
const DEFAULT_SIZE = { w: 400, h: 225 };
const MIN_SIZE = { w: 280, h: 158 };

type Layout = { x: number; y: number; w: number; h: number };

/** Keep the panel on screen: at least part of the header stays reachable. */
function clampToViewport(l: Layout): Layout {
  const w = Math.min(Math.max(l.w, MIN_SIZE.w), Math.max(MIN_SIZE.w, window.innerWidth - 32));
  const h = Math.min(Math.max(l.h, MIN_SIZE.h), Math.max(MIN_SIZE.h, window.innerHeight - 32));
  const x = Math.min(Math.max(l.x, 96 - w), window.innerWidth - 96);
  const y = Math.min(Math.max(l.y, 8), window.innerHeight - 56);
  return { x, y, w, h };
}

export default function VideoPlayer() {
  const { currentVideo, clearCurrentVideo } = useJarvisStore();
  const [hasActivated, setHasActivated] = useState(false);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [theater, setTheater] = useState(false);
  const beforeTheater = useRef<Layout | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const watchUrl = currentVideo ? `https://www.youtube.com/watch?v=${currentVideo.id}` : "https://www.youtube.com";
  const embedSrc = currentVideo
    ? `${currentVideo.embedUrl}?autoplay=1&enablejsapi=1&origin=${encodeURIComponent(
        typeof window !== "undefined" ? window.location.origin : ""
      )}`
    : "";

  // Restore the last size/position the user chose.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Layout;
      if ([parsed.x, parsed.y, parsed.w, parsed.h].every(Number.isFinite)) {
        setLayout(clampToViewport(parsed));
      }
    } catch {
      /* a corrupt entry just means the default corner */
    }
  }, []);

  // Persist the normal layout; theater size is a temporary view, not a preference.
  useEffect(() => {
    if (!layout || theater) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
    } catch {
      /* private mode / quota — the panel still works, it just won't remember */
    }
  }, [layout, theater]);

  // Keep the panel inside the window when it is resized.
  useEffect(() => {
    const onResize = () => {
      if (!layout || theater) return;
      setLayout((prev) => (prev ? clampToViewport(prev) : prev));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [layout, theater]);

  // A new video starts paused on the poster again.
  useEffect(() => {
    setHasActivated(false);
  }, [currentVideo?.id]);

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (theater) return;
    if ((e.target as HTMLElement).closest("button, a")) return;
    const panel = panelRef.current?.getBoundingClientRect();
    if (!panel) return;
    const video = panelRef.current?.querySelector("iframe")?.getBoundingClientRect();
    const start = { x: panel.left, y: panel.top, w: video?.width ?? panel.width, h: video?.height ?? DEFAULT_SIZE.h };
    const pointer = { dx: e.clientX - panel.left, dy: e.clientY - panel.top };
    const onMove = (ev: PointerEvent) => {
      setLayout(clampToViewport({ ...start, x: ev.clientX - pointer.dx, y: ev.clientY - pointer.dy }));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const video = (e.currentTarget.parentElement as HTMLElement | null)?.getBoundingClientRect();
    if (!video) return;
    const panel = panelRef.current?.getBoundingClientRect();
    if (!panel) return;
    const start = { x: panel.left, y: panel.top, w: video.width, h: video.height };
    const from = { x: e.clientX, y: e.clientY };
    const onMove = (ev: PointerEvent) => {
      setLayout(
        clampToViewport({
          ...start,
          w: start.w + (ev.clientX - from.x),
          h: start.h + (ev.clientY - from.y),
        })
      );
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Closing while in theater returns the next video to the remembered normal
  // layout, so a one-off full-screen view doesn't become the default.
  const closePlayer = () => {
    if (theater) {
      setTheater(false);
      setLayout(beforeTheater.current);
    }
    clearCurrentVideo();
  };

  const toggleTheater = () => {
    if (!theater) {
      beforeTheater.current = layout;
      const w = Math.min(window.innerWidth - 48, 1180);
      const h = Math.min(Math.round((w * 9) / 16), window.innerHeight - 190);
      setLayout({
        x: Math.round((window.innerWidth - w) / 2),
        y: Math.round((window.innerHeight - h) / 2 - 16),
        w,
        h,
      });
      setTheater(true);
    } else {
      setTheater(false);
      setLayout(beforeTheater.current);
    }
  };

  if (!currentVideo) return null;

  const size = { w: layout?.w ?? DEFAULT_SIZE.w, h: layout?.h ?? DEFAULT_SIZE.h };

  return (
    <AnimatePresence>
      <motion.div
        ref={panelRef}
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.9 }}
        style={
          layout
            ? { left: layout.x, top: layout.y, width: layout.w }
            : { right: 16, bottom: 16, width: DEFAULT_SIZE.w }
        }
        className={`fixed ${theater ? "z-[60]" : "z-50"} bg-slate-900/95 border border-cyan-500/30
                   rounded-lg overflow-hidden shadow-2xl shadow-cyan-500/20`}
      >
        {/* Header — drag handle unless theater mode pins it */}
        <div
          onPointerDown={startDrag}
          className={`flex items-center justify-between px-3 py-2 bg-slate-800/80 border-b border-cyan-500/20 ${
            theater ? "" : "cursor-grab active:cursor-grabbing touch-none select-none"
          }`}
        >
          <div className="flex-1 min-w-0 mr-2">
            <p className="text-xs text-cyan-400 font-medium truncate">
              {currentVideo.title}
            </p>
            <p className="text-[10px] text-cyan-400/60 truncate">
              {currentVideo.channel}
            </p>
          </div>
          <button
            onClick={toggleTheater}
            className="p-1 hover:bg-cyan-500/20 rounded transition-colors group mr-0.5"
            title={theater ? "Exit theater mode" : "Theater mode"}
          >
            {theater ? (
              <Minimize2 className="w-4 h-4 text-cyan-400 group-hover:text-cyan-300" />
            ) : (
              <Maximize2 className="w-4 h-4 text-cyan-400 group-hover:text-cyan-300" />
            )}
          </button>
          <button
            onClick={closePlayer}
            className="p-1 hover:bg-red-500/20 rounded transition-colors group"
            title="Close video"
          >
            <X className="w-4 h-4 text-cyan-400 group-hover:text-red-400" />
          </button>
        </div>

        {/* Video iframe */}
        <div className="relative" style={{ height: size.h }}>
          {!hasActivated && (
            <div
              onClick={() => setHasActivated(true)}
              className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-slate-900/80 backdrop-blur-sm cursor-pointer group transition-all hover:bg-slate-900/60"
            >
              <div className="p-4 rounded-full bg-cyan-500/20 group-hover:scale-110 transition-transform">
                <Play className="w-12 h-12 text-cyan-400 fill-cyan-400" />
              </div>
              <p className="mt-4 text-sm font-medium text-cyan-400 animate-pulse">Click to Play Music</p>
            </div>
          )}
          <iframe
            width={size.w}
            height={size.h}
            src={hasActivated ? embedSrc : ""}
            title={currentVideo.title}
            frameBorder="0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="block w-full h-full bg-black"
          />
          {!theater && (
            <div
              onPointerDown={startResize}
              title="Drag to resize"
              className="absolute bottom-0 right-0 z-20 h-4 w-4 cursor-nwse-resize touch-none"
              style={{
                background:
                  "linear-gradient(135deg, transparent 50%, rgba(34,211,238,0.55) 50%, rgba(34,211,238,0.55) 60%, transparent 60%, transparent 72%, rgba(34,211,238,0.55) 72%, rgba(34,211,238,0.55) 82%, transparent 82%)",
              }}
            />
          )}
        </div>

        {/* Some labels block embeds outright. Never leave the user staring at a
            white box: offer the real page instead. */}
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-t border-cyan-500/15 bg-slate-900/70">
          <span className="text-[10px] text-cyan-400/50">Blocked by the label?</span>
          <a
            href={watchUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[10px] font-medium text-cyan-300 hover:text-cyan-200 underline decoration-cyan-500/40"
          >
            Open on YouTube
          </a>
        </div>

        {/* Glow effect */}
        <div className="absolute inset-0 pointer-events-none rounded-lg ring-1 ring-cyan-500/20" />
      </motion.div>
    </AnimatePresence>
  );
}
