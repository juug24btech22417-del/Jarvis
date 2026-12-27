export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ALLOWED_OPS = new Set([
  "status",
  "start",
  "stop",
  "reconnect",
  "wireless",
  "enable-wireless",
  "action",
  "send-file",
  "screenshot",
]);

// Same-origin Next.js proxy for JARVIS Portal (matches /api/continuity/[op] and /api/relay/[op]).
async function handle(req: Request) {
  const url = new URL(req.url);
  const op = url.pathname.split("/").pop() || "";
  if (!ALLOWED_OPS.has(op)) return new Response(null, { status: 404 });

  const port = Number(process.env.JARVIS_REMOTE_PORT) || 3311;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/portal/${op}${url.search}`, {
      method: req.method,
      cache: "no-store",
      headers: { "Content-Type": req.headers.get("content-type") || "application/json" },
      body: req.method === "GET" ? undefined : await req.text(),
      signal: req.signal,
    });
    const headers = new Headers({
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Type": r.headers.get("content-type") || "application/json",
    });
    return new Response(r.body, { status: r.status, headers });
  } catch {
    return Response.json(
      { success: false, error: "Portal broker unavailable. Start remoteBroker on port 3311." },
      { status: 503 }
    );
  }
}

export { handle as GET, handle as POST };
