// Synced lyrics lookup for whatever the video panel is playing.
//
// LRCLIB is a free, key-less lyric database with LRC timestamps. Everything
// here is pure so the route stays a thin fetch wrapper and the matching rules
// can be tested without the network.

export interface LyricLine {
  /** Seconds into the track; null when only unsynced lyrics exist. */
  time: number | null;
  text: string;
}

export interface LyricsMatch {
  artist: string;
  track: string;
  duration: number;
  synced: boolean;
  lines: LyricLine[];
}

interface LrclibRecord {
  artistName?: string;
  trackName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

const NOISE =
  /\b(official|music|lyric|lyrics|video|audio|visualizer|4k|8k|hd|hq|remaster(?:ed)?|explicit|clean|mv|m\/v)\b/gi;

/** Remove upload decorations: "(Official 4K Video)", "[Lyrics]", trailing "| ...". */
export function cleanTitle(title: string): string {
  return title
    .split("|")[0]
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(NOISE, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** "AC/DC - Back In Black" -> { artist: "AC/DC", track: "Back In Black" }. */
export function splitArtistTrack(title: string, channel = ""): { artist: string; track: string } {
  const clean = cleanTitle(title);
  const channelName = channel
    .replace(/\s*-\s*topic$/i, "")
    .replace(/vevo$/i, "")
    .replace(/\bofficial\b/gi, "")
    .trim();

  const parts = clean.split(/\s+[-–—]\s+/);
  if (parts.length >= 2 && parts[0].length > 1 && parts.slice(1).join(" ").length > 1) {
    return { artist: parts[0].trim(), track: parts.slice(1).join(" - ").trim() };
  }
  return { artist: channelName, track: clean };
}

function normalise(text: string): string {
  // Unicode-aware: Hindi/Tamil/etc. lyrics must produce real tokens too,
  // otherwise every line normalises to "" and every section looks identical.
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
}

function tokens(text: string): Set<string> {
  return new Set(normalise(text).split(" ").filter((w) => w.length > 1));
}

function overlap(a: string, b: string): number {
  const at = tokens(a);
  const bt = tokens(b);
  if (!at.size) return 0;
  let hit = 0;
  for (const w of at) if (bt.has(w)) hit++;
  return hit / at.size;
}

/**
 * How much of `wanted` appears in `candidate` 
 * in the same order. Word bags alone accept "Back To Black" for "Back In
 * Black"; order is what separates the two songs.
 */
function orderedCoverage(wanted: string, candidate: string): number {
  const w = normalise(wanted).split(" ").filter(Boolean);
  const c = normalise(candidate).split(" ").filter(Boolean);
  if (!w.length) return 0;
  let i = 0;
  for (const word of c) if (word === w[i]) i++;
  return i / w.length;
}

/**
 * Find the part a song keeps coming back to — the chorus or main hook —
 * without inventing a timestamp: section labels are used when the file has
 * them, otherwise the earliest run of repeated lyric lines wins. Only synced
 * lyrics can answer this; unsynced text has no timeline to jump into.
 */
export function findMainPart(
  lines: LyricLine[],
  minRun = 2
): { time: number; text: string; source: "label" | "repeat" } | null {
  const timed = lines.filter((l) => l.time !== null);

  const labelled = timed.find((l) => /^\[?\s*(chorus|hook|refrain)\b/i.test(l.text.trim()));
  if (labelled?.time != null) {
    return { time: labelled.time, text: labelled.text.replace(/^\[|\]$/g, ""), source: "label" };
  }

  // Empty LRC lines and one-word interjections repeat everywhere; matching
  // them turned "the main part" into 0:00. Compare whole normalised lines
  // (Unicode-safe, so Hindi/Tamil hooks match too) and ignore very short ones.
  const usable = timed.filter((l) => normalise(l.text).length >= 6);
  if (usable.length < 6) return null;

  // A repeated intro refrain is not the main part. Skip the opening 6s/5% of
  // the song when looking for the section the song returns to.
  const lastTime = timed[timed.length - 1].time ?? 0;
  const guard = Math.max(6, lastTime * 0.05);
  const pool = usable.filter((l) => (l.time ?? 0) >= guard);
  if (pool.length < 4) return null;

  const keys = pool.map((l) => normalise(l.text));

  const runs = new Map<string, { count: number; index: number }>();
  for (let i = 0; i + minRun <= keys.length; i++) {
    const key = keys.slice(i, i + minRun).join("|");
    const seen = runs.get(key);
    if (seen) seen.count += 1;
    else runs.set(key, { count: 1, index: i });
  }

  const best = [...runs.values()]
    .filter((r) => r.count >= 2)
    .sort((a, b) => b.count - a.count || a.index - b.index)[0];
  if (!best) return null;

  const first = pool[best.index];
  if (first.time == null) return null;
  return {
    time: first.time,
    text: pool
      .slice(best.index, best.index + minRun)
      .map((l) => l.text)
      .join(" / "),
    source: "repeat",
  };
}

/** LRC " [mm:ss.xx] text " lines, including multiple stamps on one line. */
export function parseLrc(raw: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const line of (raw || "").split(/\r?\n/)) {
    const stamps = [...line.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    if (!stamps.length) continue;
    // Strip only timestamp stamps — section labels such as [Chorus] are
    // useful (they mark the main part) and must survive.
    const text = line
      .replace(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g, "")
      .trim();
    if (!text) continue;
    for (const s of stamps) {
      const fraction = s[3] ? Number(`0.${s[3]}`) : 0;
      lines.push({ time: Number(s[1]) * 60 + Number(s[2]) + fraction, text });
    }
  }
  return lines.sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
}

/**
 * Pick the record that best matches the video. Prefers synced lyrics, then
 * title/artist overlap, then runtime closeness.
 */
export function pickMatch(
  records: LrclibRecord[],
  wanted: { artist: string; track: string; duration?: number }
): LyricsMatch | null {
  const usable = records.filter((r) => !r.instrumental && (r.syncedLyrics || r.plainLyrics));
  if (!usable.length) return null;

  let best: { score: number; record: LrclibRecord } | null = null;
  for (const record of usable) {
    const trackScore = overlap(wanted.track, record.trackName ?? "");
    // Reject wrong songs outright; a partial phrase like "back in black" must
    // not resolve to an unrelated track just because its title shares a word.
    if (trackScore < 0.85) continue;
    const wantedWords = tokens(wanted.track).size;
    if (wantedWords >= 2 && orderedCoverage(wanted.track, record.trackName ?? "") < 1) continue;
    if (wantedWords === 1 && trackScore < 1) continue;
    let score = trackScore * 100;
    score += overlap(wanted.artist, record.artistName ?? "") * 30;
    if (record.syncedLyrics) score += 50;
    if (wanted.duration && record.duration) {
      score -= Math.min(45, Math.abs(wanted.duration - record.duration));
    }
    if (!best || score > best.score) best = { score, record };
  }
  if (!best) return null;

  const record = best.record;
  const synced = Boolean(record.syncedLyrics);
  const lines = synced
    ? parseLrc(record.syncedLyrics ?? "")
    : (record.plainLyrics ?? "")
        .split(/\r?\n/)
        .map((text) => text.trim())
        .filter(Boolean)
        .map((text) => ({ time: null, text }));

  if (!lines.length) return null;

  return {
    artist: record.artistName ?? wanted.artist,
    track: record.trackName ?? wanted.track,
    duration: record.duration ?? 0,
    synced: synced && lines.some((l) => l.time !== null),
    lines,
  };
}
