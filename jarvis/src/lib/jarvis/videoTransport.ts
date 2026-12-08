// Transport commands for the in-app video panel.
//
// Lives outside CommandBar so it runs before the Spotify/browser lanes (which
// used to swallow "skip to…" and "play the chorus") and so all the "what does
// this phrasing mean" rules sit in one readable place.
//
// No guessing: a chapter jump needs either a real chapter marker or a repeated
// lyric section. When neither exists the reply says so.

import { useJarvisStore } from "@/store/jarvis.store";
import { findChapter, formatTime, parseSeekOffset } from "@/lib/youtube/chapters";
import { findMainPart } from "@/lib/media/lyrics";
import type { LyricLine } from "@/lib/media/lyrics";

const CHAPTER_CUE =
  /\b(?:play|skip(?:\s+to)?|jump(?:\s+to)?|go(?:\s+to)?|take\s+me\s+to|start(?:\s+at)?)\s+(?:the\s+)?(chorus|hook|verse|intro|outro|bridge|solo|drop|main\s+part|best\s+part|good\s+part|catchy\s+part|part\s+everyone\s+knows)\b/;

const MAIN_PART = /^(?:main part|best part|good part|catchy part|part everyone knows)$/;

const SEEK =
  /\b(?:skip|jump|go|seek|start|play)(?:\s+(?:ahead|forward))?\s*(?:to|from|at)?\s*(\d{1,2}:\d{2}(?::\d{2})?|\d+\s*(?:h|hr|hrs|hour|hours|m|min|mins|minute|minutes|s|sec|secs|second|seconds)(?:\s+\d+\s*(?:seconds?|secs?))?)\b/;

/** Newer commands invalidate slower lookups so a late result cannot hijack. */
let requestSeq = 0;

export async function handleVideoTransport(lower: string): Promise<string | null> {
  const player = useJarvisStore.getState();
  const video = player.currentVideo;
  if (!video) return null;
  const mine = ++requestSeq;
  const stale = () => mine !== requestSeq;

  const loadChapters = async (): Promise<{
    duration: number;
    chapters: { seconds: number; label: string }[];
  } | null> => {
    try {
      const res = await fetch("/api/youtube", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "chapters", videoId: video.id }),
      });
      const data = await res.json();
      if (!data?.success) return null;
      return {
        duration: Number(data.duration) || 0,
        chapters: Array.isArray(data.chapters) ? data.chapters : [],
      };
    } catch {
      return null;
    }
  };

  const loadLyrics = async (duration: number): Promise<LyricLine[] | null> => {
    try {
      const params = new URLSearchParams({ title: video.title, channel: video.channel });
      if (duration > 0) params.set("duration", String(Math.round(duration)));
      const res = await fetch(`/api/lyrics?${params.toString()}`);
      if (!res.ok) return null;
      const data = await res.json();
      return Array.isArray(data?.lines) ? data.lines : null;
    } catch {
      return null;
    }
  };

  if (/\b(?:show|display|open|turn on|enable|hide|close|turn off|disable)\s+(?:the\s+)?lyrics\b/.test(lower)) {
    const on = /\b(?:show|display|open|turn on|enable)\b/.test(lower);
    player.setVideoLyrics(on);
    return on ? "Lyrics on — I'll highlight the line as it plays, Boss." : "Lyrics hidden, Boss.";
  }

  if (/\b(?:restart|start over|from the (?:top|beginning))\b/.test(lower)) {
    player.requestVideoSeek(0);
    return "Back to the start, Boss.";
  }

  const cueMatch = lower.match(CHAPTER_CUE);
  if (cueMatch) {
    const cue = cueMatch[1].replace(/\s+/g, " ");
    const wantsMain = MAIN_PART.test(cue);
    // Chapters and lyrics are independent lookups; run them together so a
    // "main part" request does not wait twice as long as it needs to.
    const [info, lines] = await Promise.all([loadChapters(), loadLyrics(0)]);
    if (stale()) return null;
    if (!info) return "I couldn't read this video's chapter list, Boss.";

    const chapter = findChapter(info.chapters, wantsMain ? "chorus" : cue);
    if (chapter) {
      player.requestVideoSeek(chapter.seconds);
      return `Jumping to "${chapter.label}" at ${formatTime(chapter.seconds)}, Boss.`;
    }

    // Most music uploads have no chapters. The lyrics do know where the song
    // repeats itself, which is what "the main part" means in practice.
    const main = lines ? findMainPart(lines) : null;
    if (main) {
      if (stale()) return null;
      player.requestVideoSeek(main.time);
      const what = wantsMain ? "main part" : cue;
      return `Jumping to the ${what} at ${formatTime(main.time)} — found it from the lyrics, Boss.`;
    }

    const labels = info.chapters.slice(0, 5).map((c) => c.label).join(", ");
    if (labels) {
      return `There's no ${cue} chapter in this video. Its chapters are: ${labels}.`;
    }
    return info.duration > 0
      ? `This video has no chapter markers and no timed lyrics, Boss — it's ${formatTime(info.duration)} long. I can jump to a time if you name one.`
      : `This video has no chapter markers, Boss, so there's no ${cue} to jump to.`;
  }

  const lastMatch = lower.match(/\b(?:last|final)\s+(\d+)\s*(?:s|sec|secs|second|seconds)\b/);
  if (lastMatch) {
    const tail = Number(lastMatch[1]);
    const info = await loadChapters();
    if (stale()) return null;
    if (info && info.duration > 0) {
      player.requestVideoSeek(Math.max(0, info.duration - tail));
      return `Jumping to the last ${tail} seconds, Boss.`;
    }
    return "I couldn't work out how long this video is, Boss.";
  }

  const seekMatch = lower.match(SEEK);
  if (seekMatch) {
    const seconds = parseSeekOffset(seekMatch[1]);
    if (seconds !== null) {
      player.requestVideoSeek(seconds);
      return `Jumped to ${formatTime(seconds)}, Boss.`;
    }
  }

  return null;
}
