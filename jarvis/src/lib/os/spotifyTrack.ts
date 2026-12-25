import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export function spotifyTrackRequest(text: string): string | null {
  const request = text.trim().replace(/^(?:hey\s+)?jarvis[\s,]+/i, "")
    .replace(/^(?:(?:can|could|would) you )?(?:please )?/i, "")
    .replace(/\s+/g, " ").replace(/[.!?]+$/, "");
  // Android's en-IN recognizer can hear "play" as "place" after Spotify.
  // Limit this correction to explicit music requests.
  const match = request.match(/^(?:(?:open|launch|start|go to) (?:the )?)?spotify(?: app)?[,\s]+(?:(?:and |then |and then )?)(?:play|place|plays|please play|put on) (.+)$/i)
    || request.match(/^(?:play|put on) (.+?) (?:on|in|using) spotify(?: please)?$/i);
  if (!match) return null;
  const query = match[1].replace(/ (?:on|in) spotify$/i, "").replace(/^(?:the )?song (?:called )?/i, "").trim();
  if (!query || /^(?:my )?(?:liked songs|music|songs?|playlist|next track)$/i.test(query)) return null;
  return query;
}

let active = false;
export async function playSpotifyTrack(query: string,signal?:AbortSignal,searchOnly=false): Promise<string> {
  if (active) return "Spotify is still searching for the previous song. Try again in a moment.";
  if (query.length > 180) return "Use a shorter track name and the artist.";
  active = true;
  try {
    const { stdout } = await run("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
      path.join(process.cwd(), "scripts", "spotify-track.ps1"),
    ], {
      signal, windowsHide: true, timeout: 31000, encoding: "utf8",
      env: { ...process.env, JARVIS_TRACK_QUERY: query, JARVIS_SEARCH_ONLY: searchOnly?"1":"0", JARVIS_ALLOW_TOP: /\b(?:music|songs?|tracks?|playlist|relaxing|jazz|classical|ambient|lo-?fi|instrumental)\b/i.test(query)?"1":"0" },
    });
    const result = JSON.parse(stdout);
    if (searchOnly) return result.searched ? "Spotify search shows "+query+"." : "Couldn't verify Spotify search. Check the Windows app and sign in.";
    if (result.ok && result.playing) return "Playing " + result.playing + " on Spotify.";
    if (result.reason === "no-match") return "No matching song found in Spotify. Check that the Windows app is signed in and try the song title with the artist.";
    return "Spotify opened, but I couldn’t verify playback. Check the selected device and the play button in Spotify.";
  } catch {
    return "Couldn’t control Spotify. Open the Windows Spotify app, sign in and try again.";
  } finally {
    active = false;
  }
}
