"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X, Play, Maximize2, Minimize2, Captions, Loader2 } from "lucide-react";
import { useJarvisStore } from "@/store/jarvis.store";
import { formatTime } from "@/lib/youtube/chapters";
import type { Chapter } from "@/lib/youtube/chapters";
import type { LyricLine } from "@/lib/media/lyrics";
import { DEFAULT_PALETTE, extractPalette } from "@/lib/media/palette";
import type { ArtworkPalette } from "@/lib/media/palette";
import { saveVideoPosition } from "@/lib/media/videoSession";

const STORAGE_KEY = "jarvis.videoPlayer.layout";
const DEFAULT_SIZE = { w: 400, h: 225 };
const MIN_SIZE = { w: 280, h: 158 };

type Layout = { x: number; y: number; w: number; h: number };

type LyricsState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; artist: string; track: string; synced: boolean; lines: LyricLine[] }
  | { status: "empty"; message: string };

/** Keep the panel on screen: at least part of the header stays reachable. */
function clampToViewport(l: Layout): Layout {
  const w = Math.min(Math.max(l.w, MIN_SIZE.w), Math.max(MIN_SIZE.w, window.innerWidth - 32));
  const h = Math.min(Math.max(l.h, MIN_SIZE.h), Math.max(MIN_SIZE.h, window.innerHeight - 32));
  // Keep the whole panel reachable: a theater window dragged half off screen
  // cannot be grabbed back, and its header is the only drag handle.
  const maxX = Math.max(8, window.innerWidth - w - 8);
  const x = Math.min(Math.max(l.x, 8), maxX);
  const y = Math.min(Math.max(l.y, 8), Math.max(8, window.innerHeight - 56));
  return { x, y, w, h };
}

export default function VideoPlayer() {
  const { currentVideo, clearCurrentVideo, videoSeek, videoLyrics, setVideoLyrics, videoNonce } =
    useJarvisStore();
  const [layout, setLayout] = useState<Layout | null>(null);
  const [theater, setTheater] = useState(false);
  const beforeTheater = useRef<Layout | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  // Playback state, mirrored from the embed's postMessage updates.
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [playerLoaded, setPlayerLoaded] = useState(false);
  const [pendingSeek, setPendingSeek] = useState<number | null>(null);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [palette, setPalette] = useState<ArtworkPalette>(DEFAULT_PALETTE);
  const [lyrics, setLyrics] = useState<LyricsState>({ status: "idle" });
  const lyricsFetchedFor = useRef<string | null>(null);
  /** Latest player state, readable from timers without stale closures. */
  const playbackRef = useRef({ time: 0, playing: false });

  const watchUrl = currentVideo ? `https://www.youtube.com/watch?v=${currentVideo.id}` : "https://www.youtube.com";
  const embedSrc = currentVideo
    ? `${currentVideo.embedUrl}?autoplay=1&mute=1&enablejsapi=1&playsinline=1&origin=${encodeURIComponent(
        typeof window !== "undefined" ? window.location.origin : ""
      )}`
    : "";

  /** Commands go straight to the iframe — no API script, no CSP script-src. */
  const sendCommand = useCallback((func: string, args: unknown[] = []) => {
    iframeRef.current?.contentWindow?.postMessage(
      JSON.stringify({ event: "command", func, args }),
      "*"
    );
  }, []);

  const seekTo = useCallback(
    (seconds: number) => {
      const target = Math.max(0, seconds);
      setCurrentTime(target);
      if (!playerLoaded) {
        setPendingSeek(target);
        return;
      }
      sendCommand("seekTo", [target, true]);
    },
    [playerLoaded, sendCommand]
  );

  // A new play request always starts at 0:00. The iframe is keyed by the
  // nonce, so the embed is rebuilt instead of resuming the old playback.
  useEffect(() => {
    setCurrentTime(0);
    setDuration(0);
    setChapters([]);
    setPlayerLoaded(false);
    setBlocked(false);
    setPendingSeek(null);
    playbackRef.current = { time: 0, playing: false };
  }, [currentVideo?.id]);

  // Asking for the song that is already open restarts it in place. Reloading
  // the embed would add a second of black screen for no reason.
  const seenNonce = useRef(videoNonce);
  useEffect(() => {
    if (videoNonce === seenNonce.current) return;
    seenNonce.current = videoNonce;
    setCurrentTime(0);
    playbackRef.current = { time: 0, playing: playbackRef.current.playing };
    sendCommand("seekTo", [0, true]);
    sendCommand("playVideo");
  }, [videoNonce, sendCommand]);

  // Remember where playback is, so "resume where I left off" has a target.
  // Saving on interval and on unmount means closing the panel still keeps it.
  useEffect(() => {
    if (!currentVideo) return;
    const save = () => saveVideoPosition(currentVideo, playbackRef.current.time);
    const timer = window.setInterval(save, 2000);
    const onHide = () => {
      if (document.hidden) save();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onHide);
      save();
    };
  }, [currentVideo]);

  // A seek request from the command bar ("play the chorus").
  useEffect(() => {
    if (!videoSeek) return;
    seekTo(videoSeek.seconds);
  }, [videoSeek, seekTo, playerLoaded]);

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

  // The embed reports time/duration/state as it plays; that drives the
  // scrubber, the karaoke highlight and autoplay-blocked detection.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      try {
        const data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        const info = data?.info;
        if (typeof info?.currentTime === "number") {
          playbackRef.current.time = info.currentTime;
          setCurrentTime(info.currentTime);
        }
        if (typeof info?.duration === "number" && info.duration > 0) setDuration(info.duration);
        if (typeof info?.playerState === "number") playbackRef.current.playing = info.playerState === 1;
      } catch {
        /* not a player message */
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // New video: reset playback state, then load duration + chapters + palette.
  useEffect(() => {
    setCurrentTime(0);
    setDuration(0);
    setChapters([]);
    setPlayerLoaded(false);
    setPendingSeek(null);
    setScrubTime(null);
    setBlocked(false);
    playbackRef.current = { time: 0, playing: false };
    setLyrics({ status: "idle" });
    lyricsFetchedFor.current = null;
    setPalette(DEFAULT_PALETTE);
    if (!currentVideo) return;

    let cancelled = false;
    fetch("/api/youtube", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "chapters", videoId: currentVideo.id }),
    })
      .then((res) => res.json())
      .then((data) => {
        if (cancelled || !data?.success) return;
        if (data.duration > 0) setDuration(data.duration);
        setChapters(Array.isArray(data.chapters) ? data.chapters : []);
      })
      .catch(() => {
        /* duration/chapters are optional; the scrubber appears once known */
      });

    extractPalette(`https://img.youtube.com/vi/${currentVideo.id}/mqdefault.jpg`)
      .then((next) => {
        if (!cancelled && next) setPalette(next);
      })
      .catch(() => {
        /* keep the HUD cyan */
      });

    return () => {
      cancelled = true;
    };
  }, [currentVideo?.id]);

  // Apply a seek that arrived before the iframe was ready. One retry because
  // the player sometimes ignores the first command right after load.
  useEffect(() => {
    if (!playerLoaded || pendingSeek === null) return;
    const target = pendingSeek;
    const first = window.setTimeout(() => sendCommand("seekTo", [target, true]), 600);
    const retry = window.setTimeout(() => {
      sendCommand("seekTo", [target, true]);
      setPendingSeek(null);
    }, 1700);
    return () => {
      window.clearTimeout(first);
      window.clearTimeout(retry);
    };
  }, [playerLoaded, pendingSeek, sendCommand]);

  // Autoplay watchdog: give the embed a moment, nudge it, and only then admit
  // the browser blocked it.
  useEffect(() => {
    if (!currentVideo || !playerLoaded) return;
    setBlocked(false);
    let second = 0;
    const first = window.setTimeout(() => {
      if (playbackRef.current.playing || playbackRef.current.time > 0.75) return;
      sendCommand("playVideo");
      second = window.setTimeout(() => {
        if (!playbackRef.current.playing && playbackRef.current.time < 0.75) setBlocked(true);
      }, 1500);
    }, 1600);
    return () => {
      window.clearTimeout(first);
      window.clearTimeout(second);
    };
  }, [currentVideo?.id, playerLoaded, sendCommand]);

  // While blocked, the user's next click anywhere (or the pill) starts playback
  // inside a real gesture, which is what browsers require.
  const resumePlayback = useCallback(() => {
    sendCommand("playVideo");
    setBlocked(false);
  }, [sendCommand]);

  useEffect(() => {
    if (!blocked) return;
    const resume = () => resumePlayback();
    window.addEventListener("pointerdown", resume, { once: true });
    return () => window.removeEventListener("pointerdown", resume);
  }, [blocked, resumePlayback]);

  // Load lyrics the first time the overlay is opened for this video.
  useEffect(() => {
    if (!currentVideo || !videoLyrics) return;
    if (lyricsFetchedFor.current === currentVideo.id) return;
    lyricsFetchedFor.current = currentVideo.id;

    let cancelled = false;
    setLyrics({ status: "loading" });
    const params = new URLSearchParams({ title: currentVideo.title, channel: currentVideo.channel });
    if (duration > 0) params.set("duration", String(Math.round(duration)));

    fetch(`/api/lyrics?${params.toString()}`)
      .then(async (res) => {
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok || !data?.success) {
          setLyrics({ status: "empty", message: data?.error ?? "No lyrics found for this video." });
          return;
        }
        setLyrics({
          status: "ready",
          artist: data.artist,
          track: data.track,
          synced: Boolean(data.synced),
          lines: data.lines ?? [],
        });
      })
      .catch(() => {
        if (!cancelled) setLyrics({ status: "empty", message: "Lyrics service unreachable." });
      });

    return () => {
      cancelled = true;
    };
  }, [currentVideo?.id, videoLyrics, duration]);

  const activeLine = useMemo(() => {
    if (lyrics.status !== "ready" || !lyrics.synced) return -1;
    const lines = lyrics.lines;
    let lo = 0;
    let hi = lines.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((lines[mid].time ?? 0) <= currentTime + 0.2) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
  }, [lyrics, currentTime]);

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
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
    const panel = panelRef.current?.getBoundingClientRect();
    if (!video || !panel) return;
    const start = { x: panel.left, y: panel.top, w: video.width, h: video.height };
    const from = { x: e.clientX, y: e.clientY };
    // A transparent shield goes over the video while resizing: without it the
    // cursor crosses the cross-origin iframe, which swallows pointermove and
    // leaves the resize stuck at its first event.
    setResizing(true);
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
      setResizing(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const startScrub = (e: React.PointerEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    const track = e.currentTarget.getBoundingClientRect();
    const at = (clientX: number) =>
      Math.min(duration, Math.max(0, ((clientX - track.left) / track.width) * duration));
    setScrubTime(at(e.clientX));
    const onMove = (ev: PointerEvent) => setScrubTime(at(ev.clientX));
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setScrubTime(null);
      seekTo(at(ev.clientX));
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
      // Header + footer + waveform: keep the whole window on screen, not just
      // the video, or the transport controls end up below the viewport.
      const chrome = 150;
      const available = Math.max(260, window.innerHeight - chrome - 24);
      const w = Math.min(window.innerWidth - 48, 1180, Math.round((available * 16) / 9));
      const h = Math.min(Math.round((w * 9) / 16), available);
      setLayout({
        x: Math.round((window.innerWidth - w) / 2),
        y: Math.max(8, Math.round((window.innerHeight - (h + chrome)) / 2)),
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
  const played = scrubTime ?? currentTime;
  const pct = duration > 0 ? Math.min(100, Math.max(0, (played / duration) * 100)) : 0;
  const nextLine =
    lyrics.status === "ready" && activeLine >= 0 ? lyrics.lines[activeLine + 1]?.text : undefined;

  return (
    <AnimatePresence>
      <motion.div
        ref={panelRef}
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.96 }}
        transition={{ type: "spring", stiffness: 320, damping: 32, mass: 0.7 }}
        style={
          layout
            ? {
                left: layout.x,
                top: layout.y,
                width: layout.w,
                borderRadius: theater ? 24 : 20,
                boxShadow: `0 40px 100px -40px rgba(0,0,0,0.95), 0 0 80px -34px ${palette.glow}`,
                transition: "border-radius 400ms ease, box-shadow 700ms ease",
              }
            : {
                right: 16,
                bottom: 16,
                width: DEFAULT_SIZE.w,
                borderRadius: 20,
                boxShadow: `0 40px 100px -40px rgba(0,0,0,0.95), 0 0 80px -34px ${palette.glow}`,
                transition: "border-radius 400ms ease, box-shadow 700ms ease",
              }
        }
        className={`fixed ${theater ? "z-[80]" : "z-[70]"} overflow-hidden border border-white/[0.07] bg-black`}
      >
        {/* Header — drag handle unless theater mode pins it */}
        <div
          onPointerDown={startDrag}
          className="relative flex cursor-grab touch-none select-none items-center justify-between bg-transparent px-3 py-2 active:cursor-grabbing"
        >
          <div className="relative flex-1 min-w-0 mr-2">
            <p className="truncate text-xs font-medium text-white/90">{currentVideo.title}</p>
            <p className="truncate text-[10px] text-white/45">{currentVideo.channel}</p>
          </div>
          <div className="relative flex items-center">
            <button
              onClick={() => setVideoLyrics(!videoLyrics)}
              className={`rounded-lg p-1.5 transition-colors ${
                videoLyrics ? "bg-white/15" : "hover:bg-white/10"
              }`}
              title={videoLyrics ? "Hide lyrics" : "Show lyrics"}
            >
              <Captions className={`h-4 w-4 ${videoLyrics ? "text-white" : "text-white/70"}`} />
            </button>
            <button
              onClick={toggleTheater}
              className="rounded-lg p-1.5 transition-colors hover:bg-white/10"
              title={theater ? "Exit theater mode" : "Theater mode"}
            >
              {theater ? (
                <Minimize2 className="h-4 w-4 text-white/70" />
              ) : (
                <Maximize2 className="h-4 w-4 text-white/70" />
              )}
            </button>
            <button
              onClick={closePlayer}
              className="group rounded-lg p-1.5 transition-colors hover:bg-red-500/20"
              title="Close video"
            >
              <X className="h-4 w-4 text-white/70 group-hover:text-red-300" />
            </button>
          </div>
        </div>

        {/* Video */}
        <div className="relative" style={{ height: size.h }}>
          <iframe
            key={currentVideo.id}
            ref={iframeRef}
            width={size.w}
            height={size.h}
            src={embedSrc}
            title={currentVideo.title}
            frameBorder="0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            onLoad={() => {
              setPlayerLoaded(true);
              // Muted autoplay is always permitted, so the panel starts by
              // itself; the handshake is what makes the embed stream time and
              // state back; unmuting then restores sound without a pause.
              const frame = iframeRef.current?.contentWindow;
              frame?.postMessage(
                JSON.stringify({ event: "listening", id: "jarvis-player", channel: "jarvis" }),
                "*"
              );
              window.setTimeout(() => {
                sendCommand("unMute");
                sendCommand("setVolume", [100]);
              }, 900);
            }}
            className="block h-full w-full bg-black"
          />
          {(
            <div
              onPointerDown={startResize}
              title="Drag to resize"
              className="absolute bottom-0 right-0 z-20 h-4 w-4 cursor-nwse-resize touch-none"
              style={{
                background:
                  "linear-gradient(135deg, transparent 50%, rgba(255,255,255,0.55) 50%, rgba(255,255,255,0.55) 60%, transparent 60%, transparent 72%, rgba(255,255,255,0.55) 72%, rgba(255,255,255,0.55) 82%, transparent 82%)",
              }}
            />
          )}

          {/* Ambient bleed from the artwork. Square music videos leave black
              gutters left and right; a blurred, edge-masked copy of the
              thumbnail colours those gutters so the panel never looks empty
              beside the picture. */}
          <div
            className="pointer-events-none absolute inset-0 z-10"
            style={{
              // Fade under the title strip so there is no visible seam
              // between the black header and the coloured picture area.
              maskImage: "linear-gradient(to bottom, transparent 0%, black 18%, black 100%)",
              WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, black 18%, black 100%)",
            }}
          >
            <div
              className="absolute inset-0"
              style={{
                backgroundColor: palette.tintStrong,
                backgroundImage: currentVideo
                  ? `url(https://img.youtube.com/vi/${currentVideo.id}/mqdefault.jpg)`
                  : undefined,
                backgroundSize: "cover",
                backgroundPosition: "center",
                filter: "blur(28px) saturate(1.35) brightness(0.95)",
                transform: "scale(1.18)",
                opacity: 0.62,
                maskImage:
                  "linear-gradient(to right, black 0%, rgba(0,0,0,0.9) 10%, transparent 32%, transparent 68%, rgba(0,0,0,0.9) 90%, black 100%)",
                WebkitMaskImage:
                  "linear-gradient(to right, black 0%, rgba(0,0,0,0.9) 10%, transparent 32%, transparent 68%, rgba(0,0,0,0.9) 90%, black 100%)",
              }}
            />
          </div>

          {resizing && <div className="absolute inset-0 z-30 cursor-nwse-resize" />}

          {/* Karaoke overlay: pointer-events-none so YouTube's own controls
              underneath stay clickable. */}
          {videoLyrics && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/90 via-black/50 to-transparent px-4 pb-5 pt-10 text-center">
              {lyrics.status === "loading" && (
                <p className="flex items-center justify-center gap-2 text-xs text-white/70">
                  <Loader2 className="h-3 w-3 animate-spin" /> Finding lyrics…
                </p>
              )}
              {lyrics.status === "empty" && (
                <p className="text-[11px] text-white/60">{lyrics.message}</p>
              )}
              {lyrics.status === "ready" && lyrics.synced && (
                <>
                  <p className="text-sm font-semibold text-white drop-shadow-[0_1px_6px_rgba(0,0,0,0.9)] sm:text-base">
                    {activeLine >= 0 ? lyrics.lines[activeLine].text : lyrics.lines[0].text}
                  </p>
                  {nextLine && <p className="mt-1 truncate text-[11px] text-white/45">{nextLine}</p>}
                </>
              )}
              {lyrics.status === "ready" && !lyrics.synced && (
                <div className="space-y-0.5">
                  {lyrics.lines.slice(0, 3).map((line, i) => (
                    <p
                      key={`${line.text}-${i}`}
                      className={`truncate ${i === 0 ? "text-xs text-white/90" : "text-[10px] text-white/45"}`}
                    >
                      {line.text}
                    </p>
                  ))}
                  <p className="pt-1 text-[9px] uppercase tracking-wider text-white/35">
                    unsynced lyrics
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Browsers can still refuse unmuted autoplay. Rather than a fake
              "now playing", say so and start on the next real click. */}
          {blocked && (
            <button
              onClick={resumePlayback}
              className="absolute bottom-3 left-3 z-30 flex items-center gap-2 rounded-full bg-black/75 px-3 py-1.5 text-[11px] font-medium text-white/90 ring-1 ring-white/20 backdrop-blur-md transition hover:bg-black/85"
            >
              <Play className="h-3 w-3 fill-current" />
              Browser paused it — click to start
            </button>
          )}
        </div>

        {/* Waveform + transport */}
        <div
          className="relative px-3 pb-2 pt-0.5"
          style={{
            background: `radial-gradient(140% 130% at 50% 125%, ${palette.tintStrong}, ${palette.tintSoft} 45%, transparent 78%)`,
            transition: "background 700ms ease",
          }}
        >
          <div
            onPointerDown={startScrub}
            className="relative h-1 w-full cursor-pointer rounded-full bg-white/10"
            title={duration > 0 ? "Click or drag to seek" : "Loading duration…"}
          >
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-cyan-400/80"
              style={{ width: `${pct}%` }}
            />
            {duration > 0 &&
              chapters.map((chapter) => (
                <span
                  key={`${chapter.seconds}-${chapter.label}`}
                  title={`${formatTime(chapter.seconds)} · ${chapter.label}`}
                  className="absolute top-1/2 h-2 w-px -translate-y-1/2 bg-white/25"
                  style={{ left: `${(chapter.seconds / duration) * 100}%` }}
                />
              ))}
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <span className="text-[10px] tabular-nums text-white/55">
              {formatTime(played)} / {duration > 0 ? formatTime(duration) : "--:--"}
            </span>
            <div className="flex items-center gap-2">
              {chapters.length > 0 && (
                <span
                  className="text-[10px] text-white/35"
                  title={chapters.map((c) => c.label).join(" · ")}
                >
                  {chapters.length} chapters
                </span>
              )}
              <a
                href={watchUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[10px] font-medium text-white/60 underline decoration-white/25 transition hover:text-white"
              >
                Open on YouTube
              </a>
            </div>
          </div>
        </div>
      </motion.div>
    </AnimatePresence>
  );
}
