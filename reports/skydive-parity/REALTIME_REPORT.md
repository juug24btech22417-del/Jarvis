# Live Orb follow-up · 20 December 2026

## How to read these runs

I submitted normal text to the production Electron Orb using its visible form. The separate Windows test instance ran on loopback port 3046 with an isolated database and no AI credentials. Playwright accessed public sites. Network requests to GitHub and PyPI are ordinary public reads. No paid model was enabled. The browser and environment can change between runs. The app's own claim field records its assessment only. The verdicts below are independent. No rate for all tasks is inferred from this sample.

The exact instructions, starting expectations and raw responses are in the paired JSON files in this folder. Timings measure submission to renderer reply, including cold starts when present. They exclude the time to speak, independent checks and starting the Orb. No one-hour soak, comparative Freefall runtime, microphone, phone or unbounded autonomous testing was performed. The existing production service on 3000 was kept separate from these trials.

## Speech and interruption

- Test 14, acting while listening, NOT TESTED. The microphone stayed off by choice. No measured partial preparation, Edge correction or abandonment of Chrome. A transcript replay would not demonstrate those properties.
- Test 15, exact mixed request, FAIL in the isolated configuration. See ff-context-raw rows 1–2. The system could not plan the music, topical research and unnamed test folder request offline. Cancellation found no active work. The isolated Spotify integration also reported no valid access token. No music continuity was demonstrated. Production credentials were not probed by that run.
- Test 15, controlled alternative, PASS for scoped file cancellation with unrelated work. See parallelStopA-raw. The assistant researched SciPy and SymPy from PyPI, read display resolution and started organizing a specified 220-file folder. Research ran for 1,179 ms. File work started 14 ms after research began and stopped after 210 ms. The second submission arrived 260 ms after the first. The first request reported the abort and returned the two records and 1920×1080. Independent checks found 198 files still in the root, 22 moved, 220 distinct names and zero content mismatches. The already completed moves remained. This does not test music or establish every cancellation race. The first fixture launch used a malformed case file and stopped before submission. The corrected launch is the one recorded.
- Test 18, voice barge-in, NOT TESTED. The two typed prompts in ff-context-raw rows 9–10 both failed without free inference. They never exercised speech interruption.

## Cross-application and media

- ff-live row 1, PASS. Chrome and Comet New Tab lookups plus display resolution took 5,752 ms together. Independent button centers were (961,26) and (354,27). Jarvis reported (961,26) and (355,27). Windows reported 1920×1080. This required foreground changes and was slow. It did not click either control.
- Row 2, UNVERIFIED. In 6,241 ms discovery returned a relevant 5:58 deep-sea exploration link, ViOIKkFUq6E. The first version did not include the public upload age in its answer. Retrieval alone does not verify recency.
- Rows 3–7, FAIL for the requested playback sequence. An ad was still playing after 24,081 ms. No confirmed humanoid robot playback, subtitle activation, intro skip, pause, seek, resume or same-creator bookmark. The dependent requests correctly refused to operate an unbound video instead of controlling a different app. Initial Windows media observation saw playback but could not establish the content identity. The follow-up build allows a longer player readiness interval within a bounded task timeout and displays the search result age. Neither change guarantees playback.
- No broad improvement to the previous partial Paint drawing, screen comprehension, general code editing, or other untested applications was established. Earlier results remain in FINAL_REPORT.md.

## Test 16 · conversational references

The original isolated five-turn sequence failed without a cloud model. The ff-references run after implementing result binding took 1,104 / 3,512 / 696 / 84 / 185 ms. The three live public projects were codecrafters-io/build-your-own-x, sindresorhus/awesome and public-apis/public-apis. A separate browser window title check confirmed the second project. The comparison used the first two records and the saved text exactly matched the response. Its depth was limited to description, language and stars. The explanation extracted irrelevant promotional README lines. That is a partial result. I revised extraction to inspect Markdown structure and distinguish link directories from descriptive prose.

## Tests 17 and 19 · changing UI

The ambiguous setting question received a request to identify the app and control in 77 ms on ff-references row 6. This is appropriate clarification, not completed guidance. A separate named-control test used the real Comet toolbar. ff-pointerB and ff-pointerD observed a 63×72 pointer move from (323,-9) to (413,105) when the browser moved. Its final center (444.5,141) matched the independently observed button (444,141). Those runs took 6,857 and 6,858 ms to acknowledge. This is working motion tracking with slow startup. The first observer caught startup at (0,0). Attempts to switch away did not establish foreground loss, so disappearance was unverified. A minimized-window check was subsequently added. The separate ff-focus through ff-focusD attempts found no Home button. Attempts to force foreground interruption either timed out in the observer or failed to take focus. Those attempts do not establish recovery.

## Follow-up evidence and regressions

- ff-dialog and ff-dialogB, FAIL. The modal did not open in time, and the Orb incorrectly matched the window “Preview options” to an absent Preview button. This was a genuine wrong-target lookup even though there was no click. I excluded windows from control results and enforced explicit role constraints. On ff-dialogC the task started at 1797763042546 ms, the separate Windows Forms modal confirmed foreground at 1797763042793, and the task stopped at 1797763044403. The reply arrived after 2,047 ms and requested a retry. PASS for a safe stop during a read-only lookup. No autonomous recovery or physical input was tested.
- ff-final, PASS for maintaining references in this sequence. The five turns took 1,149 / 4,999 / 783 / 84 / 242 ms. The independently observed browser title contained sindresorhus/awesome. The new explanation identified a curated directory, examples, and 676 linked list entries. Independent GitHub README retrieval also counted 676. Local file readback matched the comparison exactly. The saved comparison covers stated purpose, language and star count. No technical code review was requested or performed. The follow-on ambiguous setting question returned clarification in 78 ms.
- ff-extra retrieved four data visualization repositories in 893 ms. The third and fourth results were Apache Superset and Apache ECharts. The third-result response kept the correct identity but described a directory instead of the software. PARTIAL. The correct pair was compared in 78 ms. An out-of-range request got a clarification in 126 ms. The cross-app request took 2,544 ms. Chrome's button center matched a separate toolbar observation. Windows volume before and after was 19 percent, and the display was 1920×1080. The ocean currents search timed out at the renderer after 39,055 ms. FAIL. There is no evidence establishing which internal operation caused that timeout. The next build tightened the directory test and added a separate abort deadline for browser requests.

## Final build sASR2n6xocJsegNajXrns

The production build and TypeScript validation succeeded. The three offline component suites passed 15, 15 and 16 checks. Lint was disabled for these production builds. The systeminformation import warning remains. This is a local engineering checkpoint. The following results used the final isolated build.

- ff-check rows 1–4 repeated the data visualization exercise in 1,134 / 559 / 76 / 90 ms. The explanation now included Superset's SQL data engine and driver requirements, consistent with its README. The comparison still uses metadata and the out-of-range item was refused. Row 5 took 3,728 ms for the Chrome button, volume and display lookup. Independent readings matched at 19 percent.
- ff-check row 6, PASS for public search after the earlier timeout. It returned the requested recent ocean currents video in 5,797 ms. Independent retrieval of the watch page returned HTTP 200, video ID GiwzN1k9eYE, a relevant title, 8 December 2026 publication and 800 seconds duration. Search displayed 13:21, a one-second difference. This was within the 15-minute constraint. A single success does not prove the timeout cannot recur.
- ff-smoke row 1 completed in 649 ms. The independently observed Chrome Back center was (25,80), physical display 1920×1080, volume 19 percent before and after. Rows 2–4 took 932 / 693 / 91 ms. For a new audio editing query the second selection was krillinai/OpenCreator. The comparison paired it with OpenTalker/video-retalking. The second and third projects concern media processing, and search ranking by stars does not guarantee ideal relevance.

- ff-play, FAIL on the final build. The original complex playback request timed out during an ad after 28,443 ms. Subsequent controls and the bookmark follow-up refused missing context in 94 / 83 / 81 / 67 ms. No attempt was made to bypass ads or sign-in requirements.

## Deployment

Build sASR2n6xocJsegNajXrns is running on port 3000. Automatic approval review rejected the original combined deployment commands with “blocked by policy”. After explicit user approval a narrower restart checked the exact Node command line, staged build ID and exclusive shared owner of ports 3000, 3099 and 3311. Only the verified Jarvis server was restarted. The replacement served HTTP 200 with the expected build ID and listened on all three ports. Listening ports do not prove phone connectivity. The isolated server was stopped.

The ff-desktop run used the Electron Orb at http://127.0.0.1:3000/orb?host=electron. The same four ff-smoke prompts took 3,983 / 418 / 329 / 85 ms. A separate Windows check confirmed Chrome Back (25,80), 19 percent volume before and after, and 1920×1080 resolution. The project search, second-item inspection and comparison maintained the expected result identities. All four traces recorded zero inference calls. The first compound request was substantially slower than the isolated sample. These single observations are not stable percentiles. This check did not repeat the entire isolated matrix on the normal service.

The staged release is in jarvis/.next-orb-ff6 and the previous build remains in .next-orb-1220. When port 3000 is free the staged build can be started in the nested jarvis folder with the following PowerShell commands.

```powershell
$env:JARVIS_DIST_DIR = '.next-orb-ff6'
npm run start
```

Run npm run orb in a second shell if the Orb is closed. A clean checkout requires its own build. Generated build folders and all credentials are excluded from Git.

## Reproduction notes

Use benchmark-reproduction.md for an isolated Windows build. The test copy used a tracing root limited to its own directory after a parent-directory glob ran into a locked Windows Temp folder. No permissions were changed. Use ff-references, ff-live, ff-context and ff-extra as the case file stems. Set a different output run name to preserve earlier evidence. For the modal test run focus-fixture.ps1 -Run ff-dialogNew with the current orb-run.cjs copied into the lab. The marker contains only the submission timestamp. For pointing run observe-follow.ps1 -Run ff-pointerNew with a single Comet window and a Chrome window open. It temporarily moves Comet and attempts to restore its placement. Both helpers assume the disposable JarvisParity-1219 directory under LOCALAPPDATA. For the cancellation variant use a new local subfolder under JarvisAcceptance, populate sample1.txt through sample220.txt with the UTF-8 string parcel followed by the index repeated as one unit 4096 times, and replace the redacted path with that absolute test path before running a parallel-prefixed case. Check the full tree, names and bytes after interruption.

## Limits of the design

The adapter searches public GitHub repositories, orders results by stars, keeps at most ten and binds references within one session. A 30-minute freshness check, selection invalidation, fixed GitHub origins and exclusive file creation restrict stale or untrusted actions. Explanations draw on README content. They are not source-code reviews. Stored comparisons are plain text under Documents\Jarvis. Project selection and advice still use explicit policies and parsing rules. No fixed repository results, example answers, control coordinates or task outcomes are embedded in production. This is not a universal computer operator. See FREEFALL_REVIEW.md for the architecture comparison.
