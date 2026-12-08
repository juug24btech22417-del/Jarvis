// Chapter + duration parsing for the in-app video panel.
//
// YouTube exposes chapters only as timestamp lines in the description
// ("0:00 Intro"), plus a duration in ISO-8601. Parsing is kept pure here so the
// UI and the command router agree on what "the chorus" means.

export interface Chapter {
  seconds: number;
  label: string;
}

/** "PT4M13S" -> 253. Returns 0 when the string is not a duration. */
export function parseIsoDuration(iso: string | undefined): number {
  if (!iso) return 0;
  const m = iso.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/);
  if (!m) return 0;
  const [, d, h, min, s] = m;
  return (
    Number(d ?? 0) * 86400 +
    Number(h ?? 0) * 3600 +
    Number(min ?? 0) * 60 +
    Math.floor(Number(s ?? 0))
  );
}

/** "1:20" / "1:02:03" -> seconds. Returns null for anything else. */
export function parseTimestamp(text: string): number | null {
  const m = text.trim().match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const [, h, min, sec] = m;
  const hours = Number(h ?? 0);
  const minutes = Number(min);
  const seconds = Number(sec);
  if (seconds > 59) return null;
  if (!h && minutes > 59) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

export function formatTime(total: number): string {
  const t = Math.max(0, Math.floor(total));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

const LINE = /^\s*[([]?((?:\d{1,2}:)?\d{1,2}:\d{2})[)\]]?\s*[-–—:|]?\s*(.+?)\s*$/;

/**
 * A spoken offset: "1:20", "90 seconds", "1 minute 20", "2 mins".
 * Bare numbers are rejected — "skip to 30" is too ambiguous to act on.
 */
export function parseSeekOffset(text: string): number | null {
  const raw = text.trim().toLowerCase();
  const stamp = parseTimestamp(raw);
  if (stamp !== null) return stamp;

  const m = raw.match(
    /^(?:(\d+)\s*(?:h|hr|hrs|hour|hours))?\s*(?:(\d+)\s*(?:m|min|mins|minute|minutes))?\s*(?:(\d+)\s*(?:s|sec|secs|second|seconds))?$/
  );
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  const seconds = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return seconds > 0 ? seconds : null;
}

/**
 * Pull chapter lines out of a description. YouTube treats a description as
 * chaptered only when the first stamp is 0:00 and there are at least three
 * entries; we are more lenient (two is enough to jump between) but still
 * require increasing timestamps inside the video.
 */
export function parseChapters(description: string, duration = 0): Chapter[] {
  const chapters: Chapter[] = [];
  for (const line of (description || "").split(/\r?\n/)) {
    const m = line.match(LINE);
    if (!m) continue;
    const seconds = parseTimestamp(m[1]);
    if (seconds === null) continue;
    if (duration > 0 && seconds > duration) continue;
    const label = m[2].replace(/\s+/g, " ").trim();
    if (!label) continue;
    const last = chapters[chapters.length - 1];
    if (last && seconds <= last.seconds) continue;
    chapters.push({ seconds, label });
  }
  return chapters.length >= 2 ? chapters : [];
}

/** Find the chapter a spoken cue refers to ("the chorus", "guitar solo"). */
export function findChapter(chapters: Chapter[], cue: string): Chapter | null {
  const needle = cue.toLowerCase().replace(/^the\s+/, "");
  const alias: Record<string, RegExp> = {
    chorus: /chorus|hook|refrain/i,
    hook: /hook|chorus|refrain/i,
    verse: /verse/i,
    intro: /intro|opening/i,
    outro: /outro|ending/i,
    bridge: /bridge|breakdown|middle/i,
    solo: /solo/i,
    drop: /drop|beat\b/i,
  };
  const re = alias[needle] ?? new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  return chapters.find((c) => re.test(c.label)) ?? null;
}
