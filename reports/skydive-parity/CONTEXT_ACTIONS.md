# Orb context and cross-app checks · 21 December 2026

## Scope

The local router handles common instructions, then the verified free model can translate unfamiliar phrasing into a bounded set of actions. The binder accepts only supported operations and fields. The action graph serializes model-proposed steps and preserves cancellation and resource locks. Windows remains the source of truth for paths, Explorer handles and control labels. Model interpretation can still lose an objective, so traces mark it for review even when individual tools return results.

The local folder summary counts immediate files, extensions and subfolders. It does not read document contents. Periods use local calendar boundaries and file creation time. A copied file can therefore differ from its browser download date. The viewer is Edge for PDFs, selected image formats and text. Verification observes a window title, which cannot prove rendering or distinguish identical basenames across tabs. Reading an unknown UI uses Windows accessibility. No model-generated mouse coordinates, shell commands or broad permission to click arbitrary controls were added.

## How these checks ran

The harness opened the production Electron renderer on an isolated production Next server and typed the case files in sequence. The fixture on Desktop was Marigold 7215 with empty Orbit, current.txt, December.pdf and three equal-sized one-page PDFs created with November 3, 17 and 30 timestamps. The December file was created December 21. Only synthetic files were targeted. The folder observer independently checked Explorer after each turn. Tests operated on the Windows desktop, with microphone off. These are regression sequences, including reruns after fixes. The elapsed ms fields measure Orb responses. A tool claim is not independent validation.

## Findings before the final rerun

- chain-folder-context-a opened the fixture, counted the correct contents, entered Orbit, went back and found the oldest November PDF. A malformed date phrase with an explicit source fell through to unavailable inference. The next run (context-b) selected Leaf-30.pdf and Edge later showed its title, but Explorer was still in front at verification. This was partial.
- chain-folder-close-a closed the fixture's Explorer window in 398 ms. A separate Shell enumeration confirmed its removal. The audio pause reply was not independently timed.
- chain-music-a opened Spotify in 6.94 s cold. Search verification timed out in 19.12 s. Playback then reported Ankit Tiwari in 3.18 s. A separate Windows inspection showed the matching title, a Now playing entry and Pause. After recognizing the results heading, chain-search-b verified the spaced query in 2.76 s. A different paraphrase was lost to legacy routing.
- chain-folder-natural exposed a rejected plan, malformed JSON and a correct December result. The Back button was unavailable without previous history. One lookup lost focus. No action was credited for those failures.
- chain-controls-a verified foreground processes for Notepad, Paint, Settings and Spotify. Jarvis identified the File menus and Home and gave alternatives for an absent button. Those coordinates were not independently verified. Spotify Search was missed despite a separately observed accessible Search button. The native tree walker had excluded all Chromium-based desktop content.
- The first build found the installed Prisma client out of sync with the repository's Undo schema. Regenerating the client after stopping the verified Jarvis development server fixed compilation. No user database reset or migration was performed.

Use the raw JSON files alongside this report. The synthetic examples and model availability do not establish universal app coverage.

## Additional iterations

- chain-folder-context-c verified the folder summary (77 ms), entering Orbit (361 ms), going back (346 ms), finding Leaf-3.pdf (114 ms), and Leaf-30.pdf appearing in foreground Edge (1,095 ms) after opening the folder (2,825 ms). The window title was independently visible. An earlier Edge tab with that filename had been opened in the partial run, so this does not prove creation of a unique new tab.
- chain-folder-transfer found the correct file type counts, recognized a tie among equal-size PDFs, identified the empty folder and returned to its parent. An indirect request for the first PDF from the preceding month failed. The natural-b rerun correctly resolved a similar question, then failed a December paraphrase. A disabled Explorer Back button was reported as disabled. A focus change interrupted another lookup.
- chain-search-c verified the first spaced query. The second search included the service suffix in the query. The independent Spotify heading showed that error. The binder subsequently stripped trailing service qualifiers. The second controls run found both Search and Clear search field and declined to pick. Exact accessible labels are now considered before token overlap.
- chain-folder-transfer-b was a regression under desktop contention. Terminal stayed in front. The session lost its folder reference and multiple subsequent actions failed. Even after an Explorer window appears, focus and history may differ. The local observer now checks for an active Explorer on more relative requests.

## Undo boundaries

The Orb offers a selector for reversible entries among the most recent 50 actions in the local tape. Existing tape limits are seven days and 500 entries. Multi-step previews from the Orb bind confirmations to the ordered IDs. Existing executors have different protections. An opened app may have changed since launch. Review the plan before approving a batch. External services and arbitrary native interactions have no universal rollback.

The new file deletion path uses an exact name and a local parent folder. A preview requires another turn with the exact name within 90 seconds. The confirmation checks file identity, timestamps, size, stop epoch and safety binding. Eligible files move into a private user-local Jarvis Recovery directory on the same volume. If logging fails, Jarvis attempts to restore the original. Recovery uses an exclusive hard link and cannot overwrite an existing file. Backups can remain after a tape entry expires. The feature does not support bulk deletion, linked files, arbitrary folders or files over 64 MB. The older file management API still exists for other clients.

The first isolated delete test used a disposable database missing TapeEntry. Both commands rolled back. Independent SHA-256 reads found the original bytes intact. After applying the repository schema to that disposable database, chain-delete-b and chain-spare-b each showed a preview before the matching confirmation. Repeating the confirmation was rejected. The Electron harness selected the older deletion from the dropdown, clicked Undo and verified that the newer file was still absent. It then restored the newer file. Both SHA-256 values in restore-fixture-b-raw.json matched their pre-test values. The harness used a DOM change event for the selection and an Electron mouse event for the button.

## Paint and context

The first sailboat run stopped because part of the canvas was obscured. The second timed out. The third painted all proposed paths, but the sails and hull were poorly arranged. The first house had misplaced windows. The kite request returned an incomplete model response and the rocket found insufficient blank space. These are failures or partial outcomes despite some successful stroke-level checks.

The next iteration uses a separate untitled window, a model-generated set of named shapes and paths, verified pointer positions and a local pixel comparison. A follow-up can refer to a verified drawing for five minutes. A per-drawing key, window handle, canvas bounds and pixel snapshot bind the fill to that drawing. Paint's own palette and Fill tool apply the colour to enclosed white areas. Open lines and tiny regions are excluded. A changed canvas or missing reference requires a fresh drawing. Undo for individual strokes remains in Paint. This is task context and verification. No reinforcement learning training was performed.
