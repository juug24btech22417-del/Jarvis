export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ALLOWED_OPS = new Set([
  "status",
  "history",
  "prefs",
  "audit",
  "ticket",
  "incoming-poll",
  "trigger",
  "start",
  "accept",
  "decline",
  "end",
  "interrupt",
  "watch",
  "resolve-watch",
  "tasks",
  "presence",
  "approval",
]);

const PATH_MAP: Record<string, string> = {
  trigger: "call/trigger",
  start: "call/start",
  accept: "call/accept",
  decline: "call/decline",
  end: "call/end",
  interrupt: "call/interrupt",
  watch: "call/watch",
  "resolve-watch": "call/resolve-watch",
};

// Same-origin desktop proxy for JARVIS Relay. Matches /api/continuity/[op].
async function handle(req: Request) {
  const url = new URL(req.url);
  const op = url.pathname.split("/").pop() || "";
  if (!ALLOWED_OPS.has(op)) return new Response(null, { status: 404 });

  const targetOp = PATH_MAP[op] || op;
  const port = Number(process.env.JARVIS_REMOTE_PORT) || 3311;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/relay/${targetOp}${url.search}`, {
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
      { success: false, error: "Relay service unavailable. Open Phone Remote in Jarvis." },
      { status: 503 }
    );
  }
}

export { handle as GET, handle as POST };
