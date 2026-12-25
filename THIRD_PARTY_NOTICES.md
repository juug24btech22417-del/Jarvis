# Third-party notices

The MIT license applies to original Jarvis contributions for which the project has licensing rights. It does not relicense third-party software, assets, trademarks, models or services.

- Freefall (https://github.com/walidboulanouar/freefall): MIT, Copyright (c) 2026 Freefall contributors. Upstream commit 98c9b94ebe03bff926fb18f60092273ea39835f6. `jarvis/src/lib/synapse/streamGuard.ts` is adapted from `src/freefall/brain/stream_guard.py`; streamed execution stop/dedupe/cancellation semantics in `jarvis/src/lib/synapse/streamActions.ts` follow `src/freefall/brain/loop.py`. Earlier comparison reports stated that no code or binaries were imported; this adaptation changes that. Upstream source was inspected in `work/freefall-upstream` and is not vendored. Preserve the upstream MIT notice in copies.
- Dependencies: React, Next.js and Electron use MIT; Playwright and Prisma use Apache-2.0. GSAP is subject to its own applicable license terms. Consult the exact installed versions' license and notice files, including transitive dependencies, before redistribution.
- Music: the five ende.app tracks documented in .agents/skills/brag/assets/music/README.md are excluded from the MIT grant. Redistribution rights have not been established. Do not redistribute them without verifying permission; remove or replace them if permission cannot be established.
- AI models, APIs, external services and model weights remain subject to their respective provider terms. This license does not grant service access or guarantee free availability.
- J.A.R.V.I.S., Stark Industries and related Marvel-inspired branding are not licensed by this project. This is an independent project, not affiliated with or endorsed by Marvel or Disney. Third-party marks and artwork remain subject to their respective rights.

This is a preliminary notice, not an exhaustive dependency or asset audit. Preserve applicable upstream copyright and license notices.
