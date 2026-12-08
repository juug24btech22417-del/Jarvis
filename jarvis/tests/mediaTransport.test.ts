// Tests for the video transport helpers: chapter timestamps, spoken seek
// offsets, and the lyrics matcher. Pure — no network, no browser.
//
// Run with:  npx tsx tests/mediaTransport.test.ts

import {
  findChapter,
  formatTime,
  parseChapters,
  parseIsoDuration,
  parseSeekOffset,
  parseTimestamp,
} from "../src/lib/youtube/chapters";
import { findMainPart, parseLrc, pickMatch, splitArtistTrack } from "../src/lib/media/lyrics";
import { isResumeRequest } from "../src/lib/media/videoSession";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const description = `Back In Black (Official Video)

Chapters:
0:00 Intro
0:25 Chorus
1:10 Guitar solo
2:05 Final chorus
`;

const chapters = parseChapters(description, 255);
check("finds all four chapters", chapters.length === 4, String(chapters.length));
check("first chapter at zero", chapters[0]?.seconds === 0 && chapters[0]?.label === "Intro");
check("minute stamp parsed", chapters[1]?.seconds === 25);
check("second-minute stamp parsed", chapters[2]?.seconds === 70 && chapters[2]?.label === "Guitar solo");
check("chapter beyond duration dropped", parseChapters("0:00 A\n9:00 Late", 120).length === 0);
check("single stamp is not a chapter list", parseChapters("0:00 Intro", 200).length === 0);
check("bracketed stamps accepted", parseChapters("[0:00] Intro\n[0:30] Verse", 200).length === 2);

check("iso duration", parseIsoDuration("PT4M14S") === 254, String(parseIsoDuration("PT4M14S")));
check("iso duration with hours", parseIsoDuration("PT1H2M3S") === 3723);
check("bad iso duration", parseIsoDuration("nope") === 0);

check("timestamp mm:ss", parseTimestamp("1:20") === 80);
check("timestamp hh:mm:ss", parseTimestamp("1:02:03") === 3723);
check("timestamp rejects 1:99", parseTimestamp("1:99") === null);

check("spoken seconds", parseSeekOffset("90 seconds") === 90);
check("spoken minutes", parseSeekOffset("2 mins") === 120);
check("spoken compound", parseSeekOffset("1 minute 20 seconds") === 80);
check("stamp offset", parseSeekOffset("1:20") === 80);
check("bare number rejected", parseSeekOffset("30") === null);

check("format under an hour", formatTime(80) === "1:20");
check("format over an hour", formatTime(3723) === "1:02:03");

check("chorus cue matches chorus", findChapter(chapters, "chorus")?.seconds === 25);
check("cue is case/alias friendly", findChapter(chapters, "solo")?.seconds === 70);
check("missing cue returns null", findChapter(chapters, "outro") === null);

check(
  "artist/track split",
  splitArtistTrack("AC/DC - Back In Black (Official 4K Video)", "acdcVEVO").artist === "AC/DC" &&
    splitArtistTrack("AC/DC - Back In Black (Official 4K Video)", "acdcVEVO").track === "Back In Black"
);
check(
  "channel fallback is cleaned",
  splitArtistTrack("Back In Black", "AC/DC - Topic").artist === "AC/DC"
);

const lrc = parseLrc("[00:26.93] Back in black\n[00:29.79] I hit the sack\n[00:31.00]");
check("lrc lines with timestamps", lrc.length === 2 && Math.abs((lrc[0].time ?? 0) - 26.93) < 0.01);
check("lrc drops empty text", lrc.every((line) => line.text.length > 0));

const match = pickMatch(
  [
    { artistName: "AC/DC", trackName: "Back in Black", duration: 255, syncedLyrics: "[00:26.00] Back in black" },
    { artistName: "AC/DC", trackName: "Back in Black", duration: 256, syncedLyrics: "[00:26.00] Back in black" },
  ],
  { artist: "AC/DC", track: "Back In Black", duration: 255 }
);
check("synced lyrics picked", Boolean(match?.synced) && match?.lines.length === 1);
check("wrong song rejected", pickMatch(
  [{ artistName: "Other", trackName: "Back to Black", syncedLyrics: "[00:01.00] x" }],
  { artist: "AC/DC", track: "Back In Black" }
) === null, "partial title overlap must not resolve");
check("plain-only lyrics still returned", (() => {
  const plain = pickMatch(
    [{ artistName: "AC/DC", trackName: "Back in Black", plainLyrics: "Back in black\nI hit the sack" }],
    { artist: "AC/DC", track: "Back In Black" }
  );
  return plain?.synced === false && plain.lines.length === 2;
})());

const synced = parseLrc(
  [
    "[00:05.00] Oh yeah, listen now",
    "[00:09.00] First verse line one",
    "[00:12.00] First verse line two",
    "[00:20.00] Back in black, I hit the sack",
    "[00:23.00] I've been too long, I'm glad to be back",
    "[00:30.00] Second verse line one",
    "[00:33.00] Second verse line two",
    "[00:40.00] Back in black, I hit the sack",
    "[00:43.00] I've been too long, I'm glad to be back",
  ].join("\n")
);
const mainPart = findMainPart(synced);
check("main part finds the repeated hook", mainPart?.time === 20 && mainPart.source === "repeat", JSON.stringify(mainPart));

const labelled = parseLrc("[00:03.00] Verse\n[00:22.50] [Chorus]\n[00:24.00] la la");
check("labelled chorus is used directly", findMainPart(labelled)?.time === 22.5);
check(
  "unsynced lyrics cannot invent a time",
  findMainPart([{ time: null, text: "a" }, { time: null, text: "b" }, { time: null, text: "c" }, { time: null, text: "d" }]) === null
);

// Resume is opt-in: only an explicit "resume / continue" request may pick up
// where playback stopped. A plain play always starts over.
check("resume phrase is recognised", isResumeRequest("resume from where i left off"));
check("bare resume counts", isResumeRequest("resume"));
check("continue the song counts", isResumeRequest("continue the song"));
check("pick up where we stopped counts", isResumeRequest("pick up where we stopped"));
check("plain play never resumes", !isResumeRequest("play channa mereya"));
check("a seek is not a resume", !isResumeRequest("skip to 1:20"));
check("unrelated command is not a resume", !isResumeRequest("open youtube and play back in black"));

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
