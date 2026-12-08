import { NextRequest, NextResponse } from "next/server";
import { pickMatch, splitArtistTrack } from "@/lib/media/lyrics";

// LRCLIB is free and key-less. A small in-process cache keeps the panel from
// re-querying the same track every time it is reopened.
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const cache = new Map<string, { at: number; body: Record<string, unknown> }>();

const UA = "JARVIS/1.0 (local desktop assistant)";

export async function GET(req: NextRequest) {
  const title = req.nextUrl.searchParams.get("title")?.trim();
  const channel = req.nextUrl.searchParams.get("channel")?.trim() ?? "";
  const durationParam = Number(req.nextUrl.searchParams.get("duration") ?? 0);

  if (!title) {
    return NextResponse.json({ error: "title is required" }, { status: 400 });
  }

  const key = `${title}::${channel}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return NextResponse.json(hit.body);
  }

  const { artist, track } = splitArtistTrack(title, channel);
  if (!track) {
    return NextResponse.json({ error: "Could not work out a track name" }, { status: 422 });
  }

  const query = new URLSearchParams({ q: `${track} ${artist}`.trim() });
  if (Number.isFinite(durationParam) && durationParam > 0) {
    query.set("track_name", track);
    if (artist) query.set("artist_name", artist);
    query.delete("q");
  }

  try {
    const res = await fetch(`https://lrclib.net/api/search?${query.toString()}`, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return NextResponse.json(
        { error: `Lyrics service returned ${res.status}` },
        { status: 502 }
      );
    }
    const records = await res.json();
    if (!Array.isArray(records) || records.length === 0) {
      return NextResponse.json(
        { error: `No lyrics found for “${track}”` },
        { status: 404 }
      );
    }

    const match = pickMatch(records, {
      artist,
      track,
      duration: Number.isFinite(durationParam) && durationParam > 0 ? durationParam : undefined,
    });
    if (!match) {
      return NextResponse.json(
        { error: `No lyrics found for “${track}”` },
        { status: 404 }
      );
    }

    const body = {
      success: true,
      artist: match.artist,
      track: match.track,
      duration: match.duration,
      synced: match.synced,
      lines: match.lines,
      source: "LRCLIB",
    };
    cache.set(key, { at: Date.now(), body });
    return NextResponse.json(body);
  } catch (error) {
    console.error("[lyrics] lookup failed:", error);
    return NextResponse.json(
      { error: "Lyrics lookup failed — the lyrics service is unreachable" },
      { status: 502 }
    );
  }
}
