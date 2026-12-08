// One YouTube resolver for every lane (in-app overlay + desktop playback).
//
// Why this exists: the old code took search result #1. For "back in black" that
// was an unrelated track whose label also blocks embedding, so the overlay
// showed "This content is blocked" and the desktop lane tried to press "f" via
// PyAutoGUI in a Python that does not have it installed.

const API_BASE = "https://www.googleapis.com/youtube/v3";

export interface YouTubeVideo {
  id: string;
  title: string;
  channel: string;
  url: string;
  embedUrl: string;
  thumbnail: string;
}

interface RawItem {
  id?: { videoId?: string };
  snippet?: { title?: string; channelTitle?: string };
}

/** Words that carry no discriminating power in a song/video title. */
const STOP = new Set([
  "the", "a", "an", "of", "on", "in", "and", "or", "to", "for", "with", "by",
  "official", "video", "music", "lyrics", "lyric", "audio", "song", "full", "hd",
]);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w));
}

/**
 * Score a result against the query. A result that lacks the query's meaningful
 * words is almost always the wrong upload, no matter how well it ranks.
 */
export function scoreVideo(title: string, channel: string, query: string): number {
  const q = [...new Set(words(query))];
  const t = new Set(words(title));
  if (!q.length) return 0;
  const present = q.filter((w) => t.has(w)).length;
  const coverage = present / q.length;
  if (coverage < 0.6) return 0;
  let score = coverage * 100;
  // Exact phrase in the title is the strongest signal: "Back To Black" covers
  // both words but is a different song from "Back In Black".
  if (title.toLowerCase().includes(query.trim().toLowerCase())) score += 45;
  if (t.has(q[0])) score += 8; // title starts with the main word
  const c = channel.toLowerCase();
  if (/vevo|official|records|topic/.test(c)) score += 12;
  if (/\bofficial\b|audio|lyric/i.test(title)) score += 4;
  // Penalise covers/remixes/8d edits when the query did not ask for them.
  if (/cover|remix|8d|slowed|reverb|mashup|instrumental|karaoke/i.test(title) && !/cover|remix|slowed|karaoke/i.test(query)) {
    score -= 25;
  }
  if (/live at|concert/i.test(title) && !/live/i.test(query)) score -= 8;
  return score;
}

async function videosByIds(ids: string[], key: string): Promise<Map<string, { embeddable: boolean }>> {
  const out = new Map<string, { embeddable: boolean }>();
  if (!ids.length) return out;
  try {
    const res = await fetch(
      `${API_BASE}/videos?part=status&id=${ids.join(",")}&key=${key}`,
      { cache: "no-store" }
    );
    const data = await res.json();
    for (const item of data.items ?? []) {
      out.set(item.id, { embeddable: item.status?.embeddable !== false });
    }
  } catch {
    // If the status check fails, assume embeddable — the client has a fallback.
  }
  return out;
}

/**
 * Search and rank. `embeddableOnly` keeps the in-app overlay usable; the
 * desktop lane can pass false because the real YouTube page plays anything.
 */
// Repeating a request ("play X" twice, or the same chorus) should not pay for
// the network again — the overlay is expected to open in well under a second.
const CACHE_TTL_MS = 10 * 60 * 1000;
const searchCache = new Map<string, { at: number; videos: YouTubeVideo[] }>();

export async function resolveYouTube(
  query: string,
  opts: { max?: number; embeddableOnly?: boolean } = {}
): Promise<YouTubeVideo[]> {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return [];
  const max = Math.min(Math.max(opts.max ?? 10, 1), 25);
  const cacheKey = `${max}|${opts.embeddableOnly !== false}|${query.trim().toLowerCase()}`;
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.videos;

  const base = {
    part: "snippet",
    q: query,
    type: "video",
    maxResults: String(max),
    key,
  };
  const embeddableParams = new URLSearchParams({
    ...base,
    videoEmbeddable: "true",
    videoSyndicated: "true",
  });
  const plainParams = new URLSearchParams(base);

  // Search once. The plain, unfiltered search is only a fallback for the rare
  // query where the embeddable filter returns nothing — running both in
  // parallel doubled the latency of every normal request.
  const desktop = opts.embeddableOnly === false;
  const firstRes = await fetch(
    `${API_BASE}/search?${(desktop ? plainParams : embeddableParams).toString()}`,
    { cache: "no-store" }
  );
  const filteredJson = await firstRes.json().catch(() => ({}));
  if (!firstRes.ok) {
    throw new Error(filteredJson?.error?.message || `YouTube search failed (${firstRes.status})`);
  }
  let plainJson: { items?: RawItem[] } = {};
  if (!desktop && !(filteredJson.items ?? []).length) {
    const plainRes = await fetch(`${API_BASE}/search?${plainParams.toString()}`, { cache: "no-store" });
    plainJson = await plainRes.json().catch(() => ({}));
  }

  const seenIds = new Set<string>();
  const items = ([...(filteredJson.items ?? []), ...(plainJson.items ?? [])] as RawItem[]).filter((i) => {
    const id = i.id?.videoId;
    if (!id || seenIds.has(id)) return false;
    seenIds.add(id);
    return true;
  });
  const mapped = items
    .filter((i) => i.id?.videoId)
    .map((i) => {
      const id = i.id!.videoId!;
      const title = i.snippet?.title || "";
      const channel = i.snippet?.channelTitle || "";
      return {
        id,
        title,
        channel,
        url: `https://www.youtube.com/watch?v=${id}`,
        embedUrl: `https://www.youtube-nocookie.com/embed/${id}`,
        thumbnail: `https://img.youtube.com/vi/${id}/mqdefault.jpg`,
        score: scoreVideo(title, channel, query),
      };
    })
    .filter((v) => v.score > 0)
    .sort((a, b) => b.score - a.score);

  if (!mapped.length) {
    return items
      .filter((i) => i.id?.videoId)
      .map((i) => {
        const id = i.id!.videoId!;
        return {
          id,
          title: i.snippet?.title || "",
          channel: i.snippet?.channelTitle || "",
          url: `https://www.youtube.com/watch?v=${id}`,
          embedUrl: `https://www.youtube-nocookie.com/embed/${id}`,
          thumbnail: `https://img.youtube.com/vi/${id}/mqdefault.jpg`,
        };
      });
  }

  // Verify embeddability for the top few so the overlay never shows a wall.
  const top = mapped.slice(0, 4);
  const status = await videosByIds(top.map((v) => v.id), key);
  const withStatus = mapped.map((v) => ({ ...v, embeddable: status.get(v.id)?.embeddable ?? true }));
  const ordered = withStatus.sort((a, b) => Number(b.embeddable) - Number(a.embeddable) || b.score - a.score);

  const videos = ordered.map(({ score: _score, embeddable: _e, ...v }) => v);
  searchCache.set(cacheKey, { at: Date.now(), videos });
  return videos;
}
