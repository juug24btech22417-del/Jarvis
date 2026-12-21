# Explorer follow-ups and Orb toggling

## What changed

The earlier router recognized six Windows folder names. A custom destination or a transposed character could reach the model's UI-control planner. In an isolated run without credentials, “Go to Jarvis files” and “Go to dekstop” both fell through to the model instead of going to Explorer. The exact model-generated errors in the user report were not reproduced offline.

The new path resolves Windows known folders locally. It checks the actual folder name before removing generic words such as “files” from a custom destination. It considers direct children of the last verified Explorer location under the six roots, then direct children of Desktop, Documents, Downloads, Music, Pictures and Videos. It honors an explicitly named root. It can correct a single insertion, deletion, replacement or adjacent transposition in a known folder name. Custom folders require a real match. This is bounded lookup, not a recursive disk index. Linked folders, arbitrary paths and remote shares are outside this feature.

The router keeps an Explorer window reference for up to five minutes. Before navigating a single existing tab, the Windows helper checks its handle, current folder, foreground state and cancellation epoch. A changed target must be retried. If no verified window is available, Explorer can open another window. Jarvis only reports success when Windows confirms the destination and foreground window. A background opening is reported separately.

The Orb now checks whether its input is visible, even when pointer-down has blurred the field. An explicit dismissal suppresses reopening from a pending reply. A draft stays in memory while the input is closed.

## Evidence

- chain-folder-before-raw.json records the old behavior without cloud credentials.
- chain-folders-raw.json and chain-folder-edge-raw.json show the initial resolution work and background focus failures. The first Jarvis files attempt found the right folder but opened it behind Explorer. The initial nested-folder lookup subsequently lacked a verified parent. Both observations motivated the same-window change.
- composer-toggle-first-raw.json records six Electron click cycles. Each reopened the same unsent draft and then dismissed it with a second Orb click. The test blurred the input on alternate cycles. Opening took 103–169 ms. These were synthetic Electron clicks, not physical mouse measurements.

The desktop harness uses ordinary typed input and Enter. For runs starting with chain-folder it checks the resulting foreground Explorer address with a separate Windows Shell observer, keeping only approved test labels. The missing-folder and ambiguous-folder cases should leave the current location unchanged and give a useful explanation.

## Desktop repeat

The desktop run in chain-folder-desktop-raw.json reached Desktop, Jarvis files and Desktop again after the misspelling. A missing name left Desktop unchanged. Downloads, Jarvis files on Desktop and Desktop followed in order. The independent observer confirmed those seven locations. Response times in sequence were 1299, 678, 488, 69, 320, 430 and 379 ms. The file composer-toggle-desktop-raw.json records the later toggle checks. These observations apply to that build.
