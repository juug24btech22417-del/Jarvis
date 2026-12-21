import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// Works on Next 14 and 15: the external-package and tracing-root options were
// renamed between them, and an unknown key is silently ignored — which is how
// koffi ended up inside the webpack bundle and every API route started
// answering 500. Read the installed major and emit the key that version knows.
const require = createRequire(import.meta.url);
const nextMajor = Number(require('next/package.json').version.split('.')[0]);
const externalPackages = [
  'puppeteer-extra-plugin-stealth',
  'playwright-extra',
  'playwright',
  'edge-tts',
  'pdf-parse',
  'mammoth',
  'form-data',
  'koffi',
  'screenshot-desktop',
  '@duckdb/node-api',
  '@duckdb/node-bindings',
  '@modelcontextprotocol/sdk',
  'chrome-devtools-mcp',
];
const tracingRoot = fileURLToPath(new URL('../', import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  ...(nextMajor >= 15
    ? { outputFileTracingRoot: tracingRoot, serverExternalPackages: externalPackages }
    : {
        experimental: {
          outputFileTracingRoot: tracingRoot,
          serverComponentsExternalPackages: externalPackages,
        },
      }),
  // `ws` (used by Playwright for the Chrome DevTools socket) swaps its pure-JS
  // buffer codec for the optional NATIVE `bufferutil` binding, deciding with a
  // try/catch around require(). Webpack resolves that optional native module to
  // a stub instead of throwing, so the native branch is taken and every socket
  // frame >= 32 bytes dies with "bufferUtil.unmask is not a function" — inside
  // ws, as an uncaught exception. That killed the DevTools connection mid-run,
  // which is what made attaching to Chrome time out or hang for minutes.
  // WS_NO_BUFFER_UTIL is ws's own supported escape hatch back to the JS codec;
  // the native path is only a minor speedup and must never be load-bearing.
  env: {
    WS_NO_BUFFER_UTIL: "1",
  },
  // Each of these must stay OUTSIDE the webpack bundle:
  //   @duckdb/node-api            — native .node bindings, resolved at runtime
  //   @modelcontextprotocol/sdk    — subclasses/`require`s to spawn stdio servers
  //   chrome-devtools-mcp          — a spawned child process, not a library
  // Bundling any of them rewrites their module paths and the spawn/load fails
  // at runtime with an opaque error instead of at build time.
  reactStrictMode: true,
  // The floating orb is a tiny always-on-top window; the Next dev issue badge
  // covers its corner and is not useful there. Keep it off in development.
  devIndicators: false,
  // Build output directory. Overridable so an ISOLATED dev server can run
  // alongside the normal one: two `next dev` processes sharing `.next` race on
  // the same webpack chunks and corrupt them, which surfaces as
  // "Cannot find module .next/server/pages/_document.js" and a 500 on every
  // page while the affected server keeps answering API routes as if healthy.
  // scripts/e2e-routine-api.ts (which needs its own throwaway database, and so
  // its own server) points this at a temp directory. Defaults to .next.
  distDir: process.env.JARVIS_DIST_DIR || '.next',
  images: {
    domains: [],
  },
  // Required for Three.js to work properly
  webpack: (config) => {
    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      ...(process.platform === "win32" ? { "osx-temperature-sensor": false, "macos-temperature-sensor": false } : {}),
    };
    return config;
  },
  // Security headers to prevent extension injection conflicts
  headers: async () => [
    {
      source: '/:path*',
      headers: [
        {
          key: 'Content-Security-Policy',
          // worker-src blob: is load-bearing. The background ticker builds its
          // worker from a Blob URL (src/lib/backgroundTicker.ts) so air-mouse
          // and eye control keep running when the tab is not focused — the
          // browser throttles setTimeout to 1Hz in a background tab, which
          // silently stops tracking the moment you switch to Word or a game.
          // Without this directive Chrome refuses the worker and the ticker
          // quietly falls back to throttled timers.
          // frame-src is load-bearing for the in-app video player: without it
          // `default-src 'self'` blocks the youtube-nocookie iframe outright, so
          // the panel showed a black box no matter which video was picked.
          // fonts.googleapis.com/gstatic are needed by the Orbitron/Rajdhani
          // stylesheet in globals.css; without them the browser logs a CSP
          // error and the Next dev badge shows an issue count.
          value: "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' https: ws: wss:; worker-src 'self' blob:; frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com;",
        },
      ],
    },
    {
      // The MediaPipe runtime and models are ~23MB (11.7MB wasm + 3.7MB face +
      // 7.8MB hand). Served from `public/` they default to `max-age=0`, so every
      // reload re-downloads all of it before eye control / air-mouse can start.
      // These files are content-addressed by version — cache them hard.
      source: '/mediapipe/:path*',
      headers: [
        { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
      ],
    },
  ],
};

// On Next 15+, instrumentation.ts warms /api/remote/status in the serving process.
// Starting a listener here lets the Next launcher own the port while the
// route creates one-time pairing codes in a separate process.
let warmScheduled = false;
export default function config(phase) {
  // Next 14 does not enable instrumentation by default. Warm the same route
  // without issuing an invitation or starting a second broker.
  if (!warmScheduled && nextMajor < 15 && ['phase-development-server', 'phase-production-server'].includes(phase)) {
    warmScheduled = true;
    const warm = async (attempt = 0) => {
      try {
        const res = await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/remote/status?devices`, {
          signal: AbortSignal.timeout(5000),
        });
        await res.body?.cancel();
        if (res.ok) return;
      } catch { /* the server can still be starting */ }
      if (attempt < 6) setTimeout(() => warm(attempt + 1), 2500).unref();
    };
    setTimeout(warm, 2500).unref();
  }
  return nextConfig;
}
