/**
 * Where the last video stopped, so "resume from where I left off" can mean
 * something without ever resuming on its own. Playing a song always starts at
 * 0:00 unless the request explicitly asks to resume.
 */

export type SavedVideo = {
  id: string;
  title: string;
  channel: string;
  embedUrl: string;
};

export type SavedPosition = { video: SavedVideo; seconds: number };

const KEY = "jarvis.videoPosition";

export function saveVideoPosition(video: SavedVideo | null, seconds: number): void {
  if (!video || !Number.isFinite(seconds) || seconds < 1) return;
  try {
    const payload: SavedPosition = { video: { ...video }, seconds: Math.floor(seconds) };
    localStorage.setItem(KEY, JSON.stringify(payload));
  } catch {
    /* private mode / quota — resuming simply won't be offered */
  }
}

export function readVideoPosition(): SavedPosition | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedPosition;
    if (
      !parsed?.video?.id ||
      !parsed.video.embedUrl ||
      !Number.isFinite(parsed.seconds) ||
      parsed.seconds < 1
    ) {
      return null;
    }
    return { video: parsed.video, seconds: parsed.seconds };
  } catch {
    return null;
  }
}

/** "resume", "continue from where i left off", "pick up where i stopped"… */
export function isResumeRequest(text: string): boolean {
  const t = text.toLowerCase();
  const verb = /\b(resume|continue|pick\s+up|carry\s+on)\b/.test(t);
  const where = /\b(where\s+(i|we)\s+(left|stopped|paused)|left\s+off|stopped\s+at|from\s+the\s+start\s+no)\b/.test(t);
  const media = /\b(song|music|track|video|playback|it|this)\b/.test(t);
  const elseWhere = /\b(spotify|browser|download|mission|task|email|call)\b/.test(t);
  // "resume from where I left off" needs no noun; "resume the song" does;
  // a bare "resume" means the video unless another target is named.
  return verb && (where || media || (/\bresume\b/.test(t) && !elseWhere));
}
