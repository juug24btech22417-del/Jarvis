import { readFile } from "node:fs/promises";
import path from "node:path";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Same-origin desktop access. Never forward cookies, caller headers or a
// client-selected host to the paired-device broker.
async function handle(req: Request) {
  const url = new URL(req.url);
  const op = url.pathname.split("/").pop() || "";
  if (req.method === "GET" && ["folders.js","continuity.js", "bridges.js","air.js","continuity.css", "passage.js", "pdf.js", "pdf.worker.js"].includes(op)) {
    const file = await readFile(path.join(process.cwd(), "phone-app", op));
    return new Response(new Uint8Array(file), { headers: {
      "Content-Type": op.endsWith(".css") ? "text/css" : "text/javascript", "Cache-Control": "no-store",
    } });
  }
  if (!["sync","send","file","data","action","command","erase","presence"].includes(op)) return new Response(null,{status:404});
  if (req.method === "POST" && !req.headers.get("content-type")?.match(/^(application\/json|application\/octet-stream)\b/)) return new Response(null,{status:415});
  try {
    const init: RequestInit & {duplex: "half"} = {
      method: req.method, cache: "no-store", duplex: "half",
      headers: { "Content-Type": req.headers.get("content-type") || "application/json" },
      body: req.body, signal: req.signal,
    };
    const r = await fetch("http://127.0.0.1:" + (Number(process.env.JARVIS_REMOTE_PORT) || 3311) +
      "/api/continuity/" + op + url.search, init);
    const headers = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options":"nosniff" });
    for (const key of ["content-type","content-disposition","content-length"]) {
      const value = r.headers.get(key);
      if (value) headers.set(key, value);
    }
    // `soft=1`: the orb shows the broker's message itself; answer 200 so the
    // browser console stays clean when no phone is connected.
    if (r.status === 400 && url.searchParams.get("soft") === "1") {
      return new Response(await r.text(), { status: 200, headers });
    }
    return new Response(r.body, { status: r.status, headers });
  } catch {
    return Response.json({error:"Open Phone Remote in Jarvis to start the laptop connection."},{status:503});
  }
}
export { handle as GET, handle as POST };
