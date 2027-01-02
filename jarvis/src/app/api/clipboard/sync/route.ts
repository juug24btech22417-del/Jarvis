import { NextRequest, NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { getWinHelper } from "@/lib/synapse/winHelper";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Two-way clipboard sync between the laptop and the paired Jarvis phone.
// Supports plain text (large text too) and images. The phone polls this route
// while Jarvis is open on its screen. Only changes since the last poll are
// copied, and `reset` re-baselines both clipboards without overwriting them
// (used when the user turns sync back on).
type Clip = { kind: "text" | "image" | "none"; data: string; mime: string };
type SyncState = { prevPhone: string | null; prevLaptop: string | null; pending: boolean };

const g = globalThis as unknown as { __jarvisClipboardSync?: SyncState };
function state(): SyncState {
  if (!g.__jarvisClipboardSync) g.__jarvisClipboardSync = { prevPhone: null, prevLaptop: null, pending: false };
  return g.__jarvisClipboardSync;
}

const MAX_CHARS = 25_000_000;
const clean = (value: unknown) => (typeof value === "string" ? value.slice(0, MAX_CHARS) : "");
const fingerprint = (c: Clip) =>
  c.kind === "none" || !c.data
    ? "none"
    : createHash("sha256").update(c.kind).update("\0").update(c.data).digest("hex");

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const rawKind = body.kind === "image" ? "image" : body.kind === "text" ? "text" : body.kind === undefined && body.text ? "text" : "none";
  const rawData = body.kind === undefined ? clean(body.text) : clean(body.data);
  const phone: Clip = {
    kind: rawData ? rawKind : "none",
    data: rawData,
    mime: clean(body.mime) || "image/png",
  };
  const reset = body.reset === true;

  const helper = getWinHelper();
  const got = await helper
    .request<{ ok?: boolean; kind?: string; data?: string; mime?: string }>("clipboard_get_all", {}, 3000)
    .catch(() => null);
  if (!got || got.ok === false) {
    return NextResponse.json({ ok: false, error: "The laptop clipboard is unavailable." }, { status: 503 });
  }
  const laptopKind = got.kind === "image" ? "image" : got.kind === "text" ? "text" : "none";
  const laptopData = clean(got.data);
  const laptop: Clip = {
    kind: laptopData ? laptopKind : "none",
    data: laptopData,
    mime: clean(got.mime) || "image/png",
  };

  const s = state();
  const phoneFP = fingerprint(phone);
  const laptopFP = fingerprint(laptop);

  // First contact or the user just turned sync on: remember both clipboards
  // without copying anything.
  if (reset || s.prevPhone === null || s.prevLaptop === null) {
    s.prevPhone = phoneFP;
    s.prevLaptop = laptopFP;
    s.pending = false;
    return NextResponse.json({ ok: true, set: false, kind: "none", data: "" });
  }

  const phoneChanged = phoneFP !== s.prevPhone;
  const laptopChanged = laptopFP !== s.prevLaptop;

  if (phoneFP === laptopFP) {
    s.prevPhone = phoneFP;
    s.prevLaptop = laptopFP;
    s.pending = false;
    return NextResponse.json({ ok: true, set: false, kind: "none", data: "" });
  }

  const toPhone = () =>
    laptop.kind !== "none" && laptop.data
      ? NextResponse.json({ ok: true, set: true, kind: laptop.kind, data: laptop.data, mime: laptop.mime })
      : NextResponse.json({ ok: true, set: false, kind: "none", data: "" });

  if (phoneChanged && !laptopChanged) {
    // A new copy on the phone: put it on the laptop clipboard. Keep the old
    // baseline on failure so the next poll retries (and never pushes the stale
    // laptop text back over the phone copy).
    if (phone.kind !== "none" && phone.data) {
      const set =
        phone.kind === "image"
          ? await helper.request<{ ok?: boolean }>("clipboard_set_image", { data: phone.data, mime: phone.mime }, 8000).catch(() => null)
          : await helper.request<{ ok?: boolean }>("clipboard_set", { text: phone.data }, 8000).catch(() => null);
      if (set?.ok !== false && set) {
        s.prevPhone = phoneFP;
        s.prevLaptop = laptopFP;
        s.pending = false;
        return NextResponse.json({ ok: true, set: false, kind: "none", data: "", laptopSet: true });
      }
    }
    return NextResponse.json({ ok: true, set: false, kind: "none", data: "" });
  }

  if (laptopChanged && !phoneChanged) {
    // A new copy on the laptop: update the baseline for the laptop only; the
    // phone baseline advances once the phone confirms it has the new clip.
    s.prevLaptop = laptopFP;
    s.pending = true;
    return toPhone();
  }

  if (!phoneChanged && !laptopChanged) {
    // Retry a laptop copy the phone has not confirmed yet. Differing baselines
    // alone (for example right after reset) must not overwrite either device.
    if (s.pending) return toPhone();
    return NextResponse.json({ ok: true, set: false, kind: "none", data: "" });
  }

  // Both changed in the same poll window: keep the laptop copy and send it on
  // the next poll (laptop wins the tie).
  s.prevPhone = phoneFP;
  s.prevLaptop = laptopFP;
  s.pending = laptop.kind !== "none" && !!laptop.data;
  return NextResponse.json({ ok: true, set: false, kind: "none", data: "" });
}
