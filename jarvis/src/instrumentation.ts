// Next.js instrumentation — runs once per server process start.
//
// Watcher heartbeat: browser watchers (price alerts etc.) must keep
// ticking even when the Browser Ops panel is closed. This interval
// calls the watcher check endpoint every 10 minutes, server-side, no
// UI required. Per-watcher interval guards inside the endpoint make
// duplicate ticks harmless.
//
// DB warmup: the first Prisma query after a cold start can take tens
// of seconds (engine spawn + schema check), which used to land right
// in the middle of the first chat message. We touch the DB in the
// background at boot instead, so a "whats up" at t+5s gets answered
// by an already-warm connection.

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { installZeroCost } = await import("@/lib/synapse/freePolicy");
  installZeroCost();

  // ── Network resilience (installed before any request is served) ──
  // A transient DNS failure inside the Node process makes EVERY provider fail
  // at the same instant with `TypeError: fetch failed` — Groq, Gemini,
  // OpenRouter and NVIDIA together — which looks like "all models are down"
  // and reads as rate limiting, though the providers were never contacted.
  // Measured on this machine, curl reaches the same hosts successfully while
  // Node reports fetch failed, and the provider logs only ever printed
  // err.message (literally "fetch failed"), hiding the real code in err.cause.
  //   • ipv4first  — a broken IPv6 route is a common cause of Node-only connect
  //                  failures while curl's happy-eyeballs silently falls back.
  //   • fetch retry — a DNS blip is sub-second; one delayed retry clears it.
  // Imported dynamically so node-only modules stay out of the edge build.
  try {
    // IMPORTANT: do NOT write `import("node:dns")` here. This file is compiled
    // by webpack for the edge runtime as well, and a "node:" specifier fails the
    // build with UnhandledSchemeError — which 500s EVERY route sharing that
    // build. getBuiltinModule (Node 22.3+) resolves it at runtime instead, so
    // webpack never sees it. Confirmed on Node v24.
    const dns = (process as unknown as { getBuiltinModule?: (n: string) => any })
      .getBuiltinModule?.("dns");
    dns?.setDefaultResultOrder?.("ipv4first");
    // fetchRetry is an app-internal module using only web APIs, so this import
    // is bundler-safe.
    const { installFetchRetry } = await import("@/lib/net/fetchRetry");
    installFetchRetry();
    console.log("[NetGuard] ipv4first + global fetch retry installed");
  } catch (err) {
    console.warn("[NetGuard] install failed (non-fatal):", (err as Error)?.message);
  }

  // ── Audio meter warmup (fire-and-forget) ──
  // The music-reactive reactor polls /api/system/audio; the first poll used
  // to spawn a cold PowerShell/WASAPI meter process mid-session, so the
  // equalizer lagged several seconds behind the music after every server
  // restart. Touching the endpoint at boot (same pattern as the watcher
  // heartbeat — an HTTP self-call keeps node-only imports out of this file,
  // which webpack compiles for the edge runtime too) makes the first poll
  // instant.
  setTimeout(
    () =>
      void fetch("http://localhost:3000/api/system/audio")
        .then(() => console.log("[AudioMeterWarmup] meter warmed via API"))
        .catch(() => {
          /* non-fatal — the meter self-starts on the first real poll */
        }),
    4000
  );

  // ── Phone-remote broker warmup ──
  // The LAN broker on port 3311 used to start only when the desktop Phone
  // Remote panel asked for a QR. Open the APK first and the phone had nothing
  // to talk to, so every tab stayed empty. Start the broker with the server.
  const startPhoneBroker = async (attempt = 0) => {
    try {
      const res = await fetch("http://localhost:3000/api/remote/status");
      if (!res.ok) throw new Error(`status ${res.status}`);
      console.log("[PhoneRemote] broker listening on port 3311");
    } catch (err) {
      if (attempt < 5) {
        setTimeout(() => void startPhoneBroker(attempt + 1), 1500 * (attempt + 1));
      } else {
        console.warn("[PhoneRemote] broker did not start:", (err as Error)?.message);
      }
    }
  };
  setTimeout(() => void startPhoneBroker(), 1200);

  const tick = async () => {
    try {
      const res = await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/browser/watch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "check" }),
      });
      const data = await res.json().catch(() => null);
      if (data?.checked > 0) {
        console.log(`[WatcherHeartbeat] checked ${data.checked} watcher(s)`);
      }
    } catch {
      // Server warming up or restarting — next tick will catch it.
    }
  };

  // First tick shortly after boot, then every 10 minutes.
  setTimeout(tick, 15_000);
  setInterval(tick, 10 * 60_000);

  console.log("[WatcherHeartbeat] armed — watchers tick every 10 min, no panel needed");

  // ── Price tracker heartbeat ──
  // The tracker used to be driven by the panel: closing the tab stopped every
  // price check and a dev-server restart reset the list to demo data. The
  // service owns its own interval, but that interval only exists once the
  // service module has been loaded — which, in a fresh server process, only
  // happened if someone opened the panel. This self-call loads it at boot, so
  // tracking is genuinely independent of the UI.
  //
  // The route's tick is unforced: it samples only products past their own
  // intervalMin, so a 5-minute heartbeat can never out-pace a retailer.
  const tickPriceTracker = async () => {
    try {
      const res = await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/price-tracker`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "tick" }),
      });
      const data = await res.json().catch(() => null);
      if (data?.checked) console.log(`[PriceTracker] sampled ${data.checked} product(s)`);
    } catch {
      // Server warming up or restarting — the next tick catches it.
    }
  };
  setTimeout(tickPriceTracker, 20_000);
  setInterval(tickPriceTracker, 5 * 60_000);
  console.log("[PriceTracker] armed — price checks run with no panel open");

  // ── Pending-email dispatcher ──
  // Emails are queued with a 30s cancel window (POST /api/composio/email/send)
  // and were supposed to be flushed by a ticker in the composio listener
  // runner — which never started it, so every scheduled email sat at
  // status="pending" past its fireAt forever. Scheduling still looked healthy
  // (the composer ran, the row appeared, the cancel window worked), which made
  // a missing heartbeat look like an outbound-mail failure.
  //
  // Driven by an HTTP self-call for the same reason as every other heartbeat in
  // this file: importing the dispatcher here (it reaches Prisma) pulls node-only
  // modules into the edge copy of instrumentation.ts and 500s EVERY route
  // sharing that build — verified: a dynamic import of it here broke all API
  // routes with "Module not found: Can't resolve 'path'". The route owns the
  // node-only imports; this file only knocks on the door.
  const dispatchEmails = async () => {
    try {
      await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/composio/email/dispatch`, { method: "POST" });
    } catch {
      // Server warming up or restarting — the next tick catches it.
    }
  };
  setTimeout(dispatchEmails, 2_000);
  setInterval(dispatchEmails, 5_000);
  console.log("[EmailDispatcher] armed — queued emails fire every 5s");

  // ── Meeting auto-attend heartbeat ──
  // Auto-attending a calendar lecture must not depend on the Automation panel
  // being open — otherwise "the bot joins my 9am class on its own" only works
  // while someone is staring at JARVIS. The service owns its own timer once its
  // module is loaded, and in a fresh process nothing imported it; this self-call
  // loads it at boot (same HTTP-knock pattern as every other heartbeat here, to
  // keep node-only imports out of the edge copy of this file).
  const tickMeetingAutoJoin = async () => {
    try {
      await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/meeting/autojoin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "tick" }),
      });
    } catch {
      // Server warming up or restarting — the next tick catches it.
    }
  };
  setTimeout(tickMeetingAutoJoin, 25_000);
  setInterval(tickMeetingAutoJoin, 60_000);
  console.log("[MeetingAutoJoin] armed — calendar checked every 60s, no panel needed");

  // ── Route compile warmup (dev only, fire-and-forget) ──
  // In dev, Next.js compiles each route on its FIRST request. A cold
  // /api/chat compile can take 10–20s, which used to land squarely on the
  // user's first message and blow past the client's timeout ("providers
  // stalled out"). Touching every heavy route at boot with a harmless GET
  // makes the first real request instant. In production these routes are
  // pre-built, so this is skipped entirely.
  if (process.env.NODE_ENV !== "production") {
    const base =
      process.env.INTERNAL_API_URL || `http://localhost:${process.env.PORT || 3000}`;
    const warmRoutes = [
      "/api/chat",
      "/api/intent",
      "/api/mcp",
      "/api/crm/dossier",
      "/api/task-agent/execute",
      "/api/explain",
      "/api/clipboard/capture",
      "/api/meeting/shadow",
      "/api/meeting/autojoin",
      "/api/sentinel/analyze",
      "/api/price-tracker",
    ];
    setTimeout(() => {
      for (const r of warmRoutes) {
        // Wrong method on purpose: Next still compiles the route module, and
        // the handler never runs (405), so no model call is made.
        void fetch(`${base}${r}`, { method: "GET" }).catch(() => {});
      }
      console.log(`[RouteWarmup] warmed ${warmRoutes.length} routes`);
    }, 2500);
  }

  // ── Background DB warmup (fire-and-forget, never blocks boot) ──
  (async () => {
    const t0 = Date.now();
    try {
      const { prisma } = await import("@/lib/db/queries");
      await prisma.$queryRaw`SELECT 1`;
      // Touch the two tables chat reads so their plans/caches are hot.
      await Promise.allSettled([
        prisma.followUpThread.findMany({ take: 1 }),
        prisma.moodSample.findMany({ take: 1 }),
      ]);
      console.log(`[DBWarmup] warm in ${Date.now() - t0}ms`);
    } catch (err) {
      console.warn(`[DBWarmup] failed after ${Date.now() - t0}ms (non-fatal):`, (err as Error)?.message);
    }
  })();
}
