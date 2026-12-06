// Autonomous Task Agent — real execution engine.
//
// A ReAct loop: the LLM looks at the goal and the trail of real tool results,
// picks ONE tool, we actually run it, and feed the true output back. Nothing
// here fabricates an outcome. Tools are the same real backends the MCP hub uses.
import { exec } from "child_process";
import { callJsonLlm } from "@/lib/llm/fastJson";
import { searchWebWithFallback } from "@/services/WebSearchFallback";
import { browserAct } from "@/services/BrowserAgentService";
import { bookMovieTickets, parseMovieGoal } from "@/services/MovieBookingService";
import { agentLlm } from "./llm";

const BASE =
  process.env.INTERNAL_BASE_URL ||
  process.env.INTERNAL_API_URL ||
  "http://localhost:3000";

export type AgentEvent =
  | { type: "status"; message: string }
  | { type: "thought"; text: string }
  | { type: "action"; step: number; tool: string; detail: string }
  | { type: "observation"; step: number; tool: string; output: string; ok: boolean }
  | { type: "final"; summary: string; ok: boolean }
  | { type: "error"; message: string };

export type Emit = (e: AgentEvent) => void;

export interface UserLocation {
  lat: number;
  lng: number;
  address?: string;
}

export interface AgentRunResult {
  ok: boolean;
  summary: string;
  steps: Array<{ tool: string; detail: string; output: string; ok: boolean }>;
}

interface Ctx {
  userLocation?: UserLocation;
  goal: string;
  /** The goal explicitly asks for a route, so directions must really open. */
  wantsDirections: boolean;
}

/** Open a URL at the OS level — this is what makes "open it" a real action. */
function launchUrl(url: string) {
  try {
    const safe = url.replace(/"/g, '""');
    if (process.platform === "win32") {
      exec(`cmd.exe /c start "" "${safe}"`, (err) => {
        if (err) console.warn("[task-agent] could not open URL:", err.message);
      });
    } else if (process.platform === "darwin") {
      exec(`open "${safe}"`);
    } else {
      exec(`xdg-open "${safe}"`);
    }
  } catch (e: any) {
    console.warn("[task-agent] could not open URL:", e?.message || e);
  }
}

function googleDirectionsUrl(origin: string | undefined, destination: string): string {
  const params = new URLSearchParams({ api: "1", destination, travelmode: "driving" });
  if (origin) params.set("origin", origin);
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

/** One real MCP call. Returns the parsed JSON (success or error). */
async function mcp(mcpName: string, action: string, params: Record<string, unknown>) {
  const res = await fetch(`${BASE}/api/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mcp: mcpName, action, params }),
  });
  return res.json();
}

const TOOL_SPECS = `Available tools (call exactly one per turn, or "batch" for independent lookups):
- maps.search { "query": "barbers", "location": "Indiranagar" } — real Google Maps place discovery. Use BEFORE any booking to find real options with ratings. Omit "location" to search near the user's live location.
- maps.directions { "destination": "...", "destinationLat": 12.9, "destinationLng": 77.6, "open": true } — real driving route (distance, duration, turns). ALWAYS pass destinationLat/destinationLng from the place's @lat,lng line; a name alone can resolve to a same-named place in another country. "open" opens the route in Google Maps on the user's screen and defaults to true whenever the goal asks for directions or navigation.
- open.url { "url": "https://..." } — really open a page, map or route in the user's browser. Use whenever the goal says open / show / pull up / take me to / let me see.
- Every maps.search result carries a details link per place — pass that link to open.url when the user wants to see a place.
- web.search { "query": "..." } — live web search. Use to find opening hours, prices, booking pages, official sites.
- github { "action": "get_repo|list_issues|list_pulls|list_commits|list_contents|list_repos", "params": { ... } } — real GitHub data. params.repo must be "owner/name".
- whatsapp.send { "contact": "mom", "message": "..." } — send a real WhatsApp message to a named contact.
- browser.act { "task": "what to accomplish", "url": "https://start-url" } — drive a REAL visible browser for things a search cannot do: add to cart, fill a booking form, click through a site.
- email.send { "to": "name@example.com", "about": "what the email should say", "subject": "optional" } — write and send a REAL email from the user's own connected Gmail. Use whenever the goal is to email / mail / write to / reply to someone. "about" is the intent in plain words, not the literal body.
- text.translate { "text": "...", "target": "Hindi" } — translate a piece of text. Use when the goal is to translate, or when the thing in front of the user is written in another language.
- memory.save { "text": "..." } — store a durable fact in JARVIS's long-term memory graph. Use when the user says remember / save / note / don't forget something.
- batch { "calls": [ { "tool": "maps.search", "args": { ... } }, { "tool": "web.search", "args": { ... } } ] } — run up to 3 independent lookups in ONE turn. Never put a browser or messaging action in a batch.
- finish { "summary": "markdown" } — end the task, stating exactly what was really accomplished and what still needs the user.`;

const SYSTEM = `You are JARVIS's Autonomous Task Agent. You actually OPERATE tools to accomplish a user's goal — you never pretend to have done something you did not.

${TOOL_SPECS}

Choosing the right site for browser.act (IMPORTANT):
- Food / groceries / delivery (pizza, biryani, restaurant food, groceries) → use https://www.swiggy.com (or https://www.zomato.com).
- Local services — barber, salon, spa, clinic, gym, restaurant table, repair → FIRST call maps.search to find real nearby providers. If the best provider has no website / booking page, do NOT drive a browser at all: finish with its name, rating, address and phone, and say plainly that booking needs a call. Only use browser.act when a real site with a booking flow exists. NEVER open a food-delivery app for a non-food task.
- Appointments/booking (movie, train, flight, hotel) → the relevant booking site (BookMyShow, IRCTC, MakeMyTrip…).
- Use web.search to find the correct URL when unsure, before opening the browser.

Location:
- If the user says "my location", "near me", "here", "to my address" → use the LIVE LOCATION given in the turn. NEVER assume Bengaluru or any other city.
- When ordering/delivering, pass the live address through so the site can use it.

Finishing (this matters more than anything else):
- Before calling finish, re-read the goal and tick off every explicit verb: find → real options returned? open / show / navigate / directions → did you CALL maps.directions or open.url? book / order / add → did a browser run really do it? send → did the message or email really go out? compare → did you name the winner and the gap? A skipped verb is a failed task, not a finished one.
- If something genuinely cannot be done (login, payment, no live address, site blocked), say that plainly instead of implying success.
- For a price/quality comparison, only compare the SAME product variant. If the listings are different SKUs or bundles, say that instead of inventing a gap.
- The final "summary" is rendered as markdown to a human. Keep it scannable: a bold one-line result, then at most 4 short bullets with the real facts (name, ★rating, distance, price, status). Link with [label](url) — never paste a bare URL into a sentence. If a route was opened, include its link as [Directions](url).

Rules:
- Prefer maps.search + web.search to gather facts before browser.act. Batch them when both are needed.
- Keep every reply small so it stays valid JSON: "thought" under 25 words; a finish "summary" under 110 words; list at most the top 3 items.
- Never repeat a search or step you already ran — reuse the result you have. If a tool failed, change approach (different query, another tool) instead of retrying it.
- Only open things (open.url, maps.directions) when the goal asks to open, show, navigate or take the user somewhere. A question like "what are their hours" belongs in the summary, not in a new browser tab.
- You have at most 6 actions for the whole task. Spend 2–3 gathering facts, then act or finish.
- One action per turn. Respond with STRICT JSON only:
  { "thought": "short reasoning", "tool": "<tool name>", "args": { ... } }
  or to end: { "thought": "...", "tool": "finish", "summary": "markdown" }`;

interface Decision {
  thought?: string;
  tool?: string;
  args?: Record<string, any>;
  summary?: string;
}

function locationLine(loc?: UserLocation): string {
  if (!loc) return "Live location: not shared (ask the user or use a search).";
  const addr = loc.address ? ` (${loc.address})` : "";
  return `Live location: ${loc.lat},${loc.lng}${addr}`;
}

async function decide(
  goal: string,
  history: string,
  loc?: UserLocation,
  timeoutMs = 12_000
): Promise<Decision | null> {
  // Keep the recent trail only — a long history makes small models drift into
  // prose (invalid JSON), which stalls the loop.
  const focused = history.length > 3500 ? history.slice(history.length - 3500) : history;
  const raw = await callJsonLlm<Record<string, any>>({
    system: SYSTEM,
    user: `${locationLine(loc)}\n\nGoal: ${goal}\n\nWhat has happened so far:\n${focused || "(nothing yet)"}\n\nYour next action as strict JSON:`,
    maxTokens: 900,
    temperature: 0.2,
    label: "TaskAgent",
    timeoutMs,
  });
  if (!raw) return null;
  // Small models occasionally rename keys. Accept the common aliases so a
  // good decision isn't thrown away over wording.
  const rawTool = raw.tool || raw.action || raw.name || raw.function || raw.tool_name;
  if (!rawTool || typeof rawTool !== "string") return null;
  // Normalise "maps_search" / "MAPS.SEARCH" → "maps.search".
  let tool = rawTool.trim().toLowerCase();
  if (!tool.includes(".")) tool = tool.replace(/_/g, ".");
  if (tool === "done" || tool === "end" || tool === "complete") tool = "finish";
  const args = raw.args || raw.arguments || raw.parameters || raw.params || {};
  const summary = raw.summary || raw.final || raw.answer || raw.message || raw.result;
  return { tool, args, thought: raw.thought || raw.reasoning, summary: typeof summary === "string" ? summary : undefined };
}

/** One transient provider hiccup must not derail an otherwise-working run. */
async function decideWithRetry(
  goal: string,
  history: string,
  loc?: UserLocation,
  timeoutMs = 12_000
): Promise<Decision | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const d = await decide(goal, history, loc, timeoutMs);
    if (d && d.tool) return d;
    if (attempt === 0) await new Promise((r) => setTimeout(r, 350));
  }
  return null;
}

function stringify(data: any, max = 1600): string {
  try {
    const s = typeof data === "string" ? data : JSON.stringify(data);
    return s.length > max ? s.slice(0, max) + "…" : s;
  } catch {
    return String(data);
  }
}

/** Human-readable trail line for an action — raw JSON args confuse people. */
function describeArgs(tool: string, args: Record<string, any>): string {
  const q = args.query ?? args.q;
  const parts: string[] = [];
  switch (tool) {
    case "maps.search":
      return `searching ${q ? `"${String(q)}"` : "places"}${args.location ? ` near ${args.location}` : " near you"}`;
    case "maps.directions":
      return `route → ${String(args.destination || "destination")}${args.open === false ? " (not opened)" : ""}`;
    case "open.url":
      return `opening ${String(args.url || "page")}`;
    case "web.search":
      return `searching the web for ${q ? `"${String(q)}"` : "the answer"}`;
    case "browser.act":
      return String(args.task || "browser task").slice(0, 110);
    case "whatsapp.send":
      return `WhatsApp → ${String(args.contact || "contact")}`;
    case "email.send":
      return `email → ${String(args.to || "recipient")}`;
    default: {
      for (const [k, v] of Object.entries(args || {})) {
        if (v == null || typeof v === "object") continue;
        const s = String(v).replace(/\s+/g, " ").trim();
        if (!s) continue;
        parts.push(`${k}: ${s.length > 60 ? s.slice(0, 57) + "…" : s}`);
        if (parts.length === 2) break;
      }
      return parts.join(" · ");
    }
  }
}

function ratingOf(p: any): number {
  const r = Number(p?.rating);
  return Number.isFinite(r) ? r : 0;
}

function reviewsOf(p: any): number {
  const n = Number(p?.totalRatings);
  return Number.isFinite(n) ? n : 0;
}

function placeLinks(p: any): string {
  const links: string[] = [];
  if (p?.website) links.push(String(p.website));
  if (p?.mapsUrl) links.push(String(p.mapsUrl));
  return links.length ? `\n   ${links.join("  |  ")}` : "";
}

/** Honest, scannable markdown when a run stops before the goal is done. */
function honestPartial(steps: AgentRunResult["steps"], reason: string): string {
  const done = steps.filter((s) => s.ok);
  const failed = steps.filter((s) => !s.ok);
  const lines = [`**I stopped before the goal was fully done.** ${reason}`];
  if (done.length) {
    lines.push("", "**What I actually got**", ...done.slice(-3).map((s) => `- ${s.output.split("\n").filter(Boolean).slice(0, 2).join(" — ").slice(0, 180)}`));
  }
  if (failed.length) {
    lines.push("", "**Where it broke**", ...failed.slice(-2).map((s) => `- ${s.tool}: ${s.output.split("\n")[0].slice(0, 160)}`));
  }
  lines.push("", "_Say the word and I'll pick it up from there._");
  return lines.join("\n");
}

/** Execute one tool call for real. Never throws — returns ok=false with the reason. */
async function executeTool(
  tool: string,
  args: Record<string, any>,
  emit: Emit,
  ctx: Ctx
): Promise<{ ok: boolean; output: string }> {
  const loc = ctx.userLocation;

  switch (tool) {
    case "maps.search": {
      const query = args.query || args.q;
      if (!query) return { ok: false, output: "maps.search needs a 'query'." };
      const params: Record<string, unknown> = { query, location: args.location };
      // No explicit location → anchor to the user's live location.
      if (!args.location && loc) {
        params.lat = loc.lat;
        params.lng = loc.lng;
        params.location = loc.address;
      }
      const j = await mcp("googlemaps", "search_places", params);
      if (!j.success) return { ok: false, output: j.error || "Maps search failed." };
      const places = (j.data || []) as any[];
      if (places.length === 0) return { ok: false, output: `No places found for "${query}".` };
      // Best-rated first so the top of the list is already the shortlist.
      const ranked = [...places].sort((a, b) => ratingOf(b) - ratingOf(a) || reviewsOf(b) - reviewsOf(a));
      const lines = ranked.slice(0, 8).map(
        (p, i) =>
          `${i + 1}. ${p.name}${ratingOf(p) ? `  ★${p.rating}${reviewsOf(p) ? ` (${reviewsOf(p)} reviews)` : ""}` : ""}\n   ${p.address || "address not listed"}${p.phone ? ` · ${p.phone}` : ""}` +
          `${p.lat != null && p.lng != null ? ` · @${p.lat},${p.lng}` : ""}${placeLinks(p)}`
      );
      return { ok: true, output: `Found ${places.length} real places (${j.source}), best rated first:\n${lines.join("\n")}` };
    }

    case "maps.directions": {
      const destination = String(args.destination || args.to || "").trim();
      const destLat = Number(args.destinationLat ?? args.destLat);
      const destLng = Number(args.destinationLng ?? args.destLng);
      const hasDestCoords = Number.isFinite(destLat) && Number.isFinite(destLng);
      if (!destination && !hasDestCoords) return { ok: false, output: "maps.directions needs a 'destination' (or destinationLat/destinationLng)." };
      const params: Record<string, unknown> = { origin: args.origin, destination };
      if (hasDestCoords) {
        params.destinationLat = destLat;
        params.destinationLng = destLng;
      }
      if (!args.origin && loc) {
        params.lat = loc.lat;
        params.lng = loc.lng;
        params.originLat = loc.lat;
        params.originLng = loc.lng;
      }
      const j = await mcp("googlemaps", "get_directions", params);
      const shouldOpen = args.open !== false && (ctx.wantsDirections || args.open === true);
      const destLabel = hasDestCoords ? `${destLat},${destLng}` : destination;
      if (!j.success) {
        // The route engine can be down; Google Maps directions still work.
        const url = googleDirectionsUrl(args.origin || loc?.address, destLabel);
        if (shouldOpen) {
          launchUrl(url);
          emit({ type: "status", message: "Opened the route in Google Maps." });
          return { ok: true, output: `Route computed by Google Maps (the distance engine was unavailable). Opened: ${url}` };
        }
        return { ok: false, output: j.error || "Directions failed." };
      }
      const url = j.data.mapsUrl || googleDirectionsUrl(args.origin || loc?.address, destLabel);
      if (shouldOpen) {
        launchUrl(url);
        emit({ type: "status", message: "Opened the route in Google Maps." });
      }
      const turns = (j.data.steps || []).slice(0, 4).join(" → ");
      return {
        ok: true,
        output:
          `${j.data.distanceKm} km · ~${j.data.durationMin} min by car, ${j.data.origin} → ${j.data.destination}.` +
          (turns ? `\nMain turns: ${turns}` : "") +
          `\n${shouldOpen ? "Opened in Google Maps: " : "Map link: "}${url}`,
      };
    }

    case "open.url": {
      const url = String(args.url || args.href || args.link || "").trim();
      if (!/^https?:\/\//i.test(url)) return { ok: false, output: "open.url needs a full http(s) URL." };
      launchUrl(url);
      let host = url;
      try {
        host = new URL(url).hostname.replace(/^www\./, "");
      } catch {}
      emit({ type: "status", message: `Opened ${host} in your browser.` });
      return { ok: true, output: `Opened ${url} in the user's browser.` };
    }

    case "web.search": {
      const query = args.query || args.q;
      if (!query) return { ok: false, output: "web.search needs a 'query'." };
      const hits = await searchWebWithFallback(query, 5);
      if (!hits.length) return { ok: false, output: `No web results for "${query}".` };
      return {
        ok: true,
        output: hits.slice(0, 5).map((h) => `• ${h.title} — ${h.url}\n  ${h.description}`).join("\n"),
      };
    }

    case "github": {
      const j = await mcp("github", args.action, args.params || {});
      if (!j.success) return { ok: false, output: j.error || "GitHub call failed." };
      return { ok: true, output: stringify(j.data) };
    }

    case "whatsapp.send": {
      const j = await mcp("whatsapp", "send_message", { contact: args.contact, message: args.message });
      if (!j.success) return { ok: false, output: j.error || "WhatsApp send failed." };
      return { ok: true, output: `Message delivered to ${j.data.recipient} at ${j.data.deliveredAt}.` };
    }

    case "email.send": {
      const to = String(args.to || args.recipient || args.toEmail || "").trim();
      if (!to) return { ok: false, output: "email.send needs a 'to' address." };
      // "about" is the intent in plain words; the endpoint composes the subject
      // and body in the right tone (with the user's real signature) and sends
      // it immediately, so the agent can report a completed action.
      const res = await fetch(`${BASE}/api/composio/email/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to,
          about: String(args.about || args.body || args.message || args.topic || "").slice(0, 1500),
          subject: args.subject,
          hint: args.hint,
          immediate: true,
        }),
      });
      const j = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string; subject?: string; to?: { email?: string } }
        | null;
      if (!res.ok || !j?.ok) {
        return { ok: false, output: `Email not sent: ${j?.error || `HTTP ${res.status}`}` };
      }
      return {
        ok: true,
        output: `Email sent to ${j.to?.email || to} with the subject "${j.subject}".`,
      };
    }

    case "text.translate": {
      const text = String(args.text || args.content || args.query || "");
      if (!text.trim()) return { ok: false, output: "text.translate needs 'text'." };
      const target = String(args.target || args.language || args.to || "English");
      const out = await agentLlm({
        system:
          `You are a translator. Translate the user's text into ${target}. Reply with the translation alone — ` +
          `no notes, no quotes, no explanation, no romanisation. Preserve line breaks and proper nouns.`,
        user: text.slice(0, 1500),
        maxTokens: 600,
        temperature: 0.1,
        label: "translate",
        timeoutMs: 12_000,
      });
      return { ok: true, output: out.trim() };
    }

    case "memory.save": {
      const text = String(args.text || args.fact || args.content || args.note || "");
      if (!text.trim()) return { ok: false, output: "memory.save needs 'text'." };
      const { extractAndStoreMemories } = await import("@/lib/memory/extractor");
      const res = await extractAndStoreMemories(text);
      const bits = [...res.addedEntities, ...res.updatedEntities];
      return {
        ok: true,
        output: bits.length
          ? `Saved to long-term memory: ${bits.slice(0, 5).join(", ")}.`
          : res.message || "Stored.",
      };
    }

    case "browser.act": {
      const baseTask = args.task || String(args.goal || "accomplish the user's goal");
      // Cinema booking has a real flow of its own (region sheet + search
      // overlay). Reusing it here keeps the task agent and the command bar
      // behaving identically instead of letting a generic agent flail at a
      // modal it cannot see past.
      const movieAsk = parseMovieGoal(ctx.goal) || parseMovieGoal(baseTask);
      if (movieAsk) {
        emit({ type: "status", message: "Opening BookMyShow and looking up the show…" });
        const m = await bookMovieTickets({
          movie: movieAsk.movie,
          city: movieAsk.city,
          lat: loc?.lat,
          lng: loc?.lng,
        });
        return { ok: m.ok, output: m.message };
      }
      const task = loc ? `${baseTask}\n\n(User's current live location: ${loc.lat},${loc.lng}${loc.address ? ` — ${loc.address}` : ""}. Use it as the delivery/booking address where relevant.)` : baseTask;
      emit({ type: "status", message: "Opening a visible browser to carry this out…" });
      try {
        // Bound the run so a stuck page can never hold the task hostage.
        const result = await Promise.race([
          browserAct({ task, url: args.url, headed: true, maxSteps: 5 }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Browser step timed out after 110s")), 110000)),
        ]);
        const acts = (result.actions || []).slice(-6).map((a) => `• ${a.type}: ${a.detail}`).join("\n");
        return {
          ok: true,
          output: `Browser finished at ${result.finalUrl} ("${result.title}").\n${result.answer || result.summary}${acts ? "\nActions:\n" + acts : ""}`,
        };
      } catch (e: any) {
        return { ok: false, output: `Browser run failed: ${e?.message || e}` };
      }
    }

    default:
      return { ok: false, output: `Unknown tool "${tool}".` };
  }
}

/**
 * Run the autonomous loop. Emits real events as it goes so the UI can show
 * every action and observation live.
 */
/** The explicit verbs in a goal that must have a real tool behind them. */
function missingVerbs(goal: string, steps: AgentRunResult["steps"]): string[] {
  const g = goal.toLowerCase();
  const used = new Set(steps.filter((s) => s.ok).map((s) => s.tool));
  const acted = used.has("browser.act");
  const opened = used.has("open.url") || used.has("maps.directions") || acted;
  const sent = used.has("whatsapp.send") || used.has("email.send");
  const sources = steps.filter((s) => s.ok && /search|directions|github|open/.test(s.tool)).length;
  const missing: string[] = [];
  if (/(^|\s)(open|navigate|directions?|route|take me|map it)\b/.test(g) && !opened) {
    missing.push("opening it on screen (open.url or maps.directions)");
  }
  if (/\b(send|message|email|mail|whatsapp|notify)\b/.test(g) && !sent) {
    missing.push("actually sending the message");
  }
  if (/\b(order|buy|book|reserve|appointment|add to cart|checkout|purchase|apply|register|sign up)\b/.test(g) && !acted) {
    missing.push("doing it in the browser (browser.act)");
  }
  if (/\b(compare|cheaper|cheapest|versus|vs\.?|difference|better than)\b/.test(g) && sources < 2) {
    missing.push("a second source so the comparison is real");
  }
  return missing;
}

/** Chosen tool turns must run for real, but identical repeats reuse the result. */
const READ_ONLY_TOOLS = new Set(["maps.search", "web.search", "github", "maps.directions"]);

/** Word order and filler words should not make two searches different. */
const SEARCH_FILLER = new Set(
  "in on the a an of for near me my our best top rated good cheap cheapest price prices buy online india indian store stores to from and with".split(" ")
);

function cacheSignature(tool: string, args: Record<string, any>): string {
  if (tool === "web.search" || tool === "maps.search") {
    const q = String(args.query ?? args.q ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, " ")
      .split(/\s+/)
      .filter((w) => w && !SEARCH_FILLER.has(w))
      .sort()
      .join(" ");
    return `${tool}:${q || "(empty)"}`;
  }
  return `${tool}:${JSON.stringify(args || {})}`;
}

/** A tool that already produced its answer twice must not be asked again. */
const MAX_CALLS: Record<string, number> = { "web.search": 3, "maps.search": 2, github: 2 };
const MAX_CALLS_DEFAULT = 3;

export async function runAutonomousTask(
  goal: string,
  emit: Emit,
  opts?: {
    userLocation?: UserLocation;
    /** Cap the ReAct rounds. The circle overlay passes a small number so an
     *  instruction asked over a screen selection stays interactive. */
    maxRounds?: number;
    /** Per-decision LLM budget. */
    decideTimeoutMs?: number;
    /** Hard wall-clock budget for the whole task. */
    maxMs?: number;
  }
): Promise<AgentRunResult> {
  const ctx: Ctx = {
    userLocation: opts?.userLocation,
    goal,
    wantsDirections: /\b(direction|directions|navigat|route|how (do|can) i (get|reach)|take me there|map it)\b/i.test(goal),
  };
  const steps: AgentRunResult["steps"] = [];
  const history: string[] = [];
  const cache = new Map<string, { ok: boolean; output: string }>();
  const callCounts = new Map<string, number>();
  const MAX_ROUNDS = opts?.maxRounds ?? 6;
  const decideTimeoutMs = opts?.decideTimeoutMs ?? 9_000;
  const maxMs = opts?.maxMs ?? 75_000;
  const startedAt = Date.now();
  let nudged = false;
  let repeats = 0;

  // Cinema booking is a real flow with its own recovery (region sheet, search
  // URL, showtime/seat pages). Run it before the planner so the task agent and
  // the command bar cannot drift apart.
  const movieAsk = parseMovieGoal(goal);
  if (movieAsk) {
    emit({
      type: "status",
      message: `Opening BookMyShow for “${movieAsk.movie}”${movieAsk.city ? ` in ${movieAsk.city}` : " near you"}…`,
    });
    const m = await bookMovieTickets({
      movie: movieAsk.movie,
      city: movieAsk.city,
      lat: ctx.userLocation?.lat,
      lng: ctx.userLocation?.lng,
    });
    emit({ type: "final", summary: m.message, ok: m.ok });
    return { ok: m.ok, summary: m.message, steps: [{ tool: "movie.booking", detail: movieAsk.movie, output: m.message, ok: m.ok }] };
  }

  emit({
    type: "status",
    message: ctx.userLocation
      ? `Using your live location${ctx.userLocation.address ? ` (${ctx.userLocation.address})` : ""}. Planning real actions…`
      : "Decomposing your goal into real, executable actions…",
  });

  const timeLeft = () => maxMs - (Date.now() - startedAt);

  const runOne = async (tool: string, args: Record<string, any>) => {
    const sig = cacheSignature(tool, args);
    const hit = cache.get(sig);
    if (hit) return { ...hit, cached: true };
    const cap = MAX_CALLS[tool] ?? MAX_CALLS_DEFAULT;
    const used = callCounts.get(tool) ?? 0;
    if (used >= cap) {
      return {
        ok: false,
        cached: false,
        output: `Skipped: ${tool} has already run ${used} times. Use the results you have or pick another tool.`,
      };
    }
    callCounts.set(tool, used + 1);
    let result: { ok: boolean; output: string };
    try {
      result = await executeTool(tool, args || {}, emit, ctx);
    } catch (e: any) {
      result = { ok: false, output: `Tool error: ${e?.message || e}` };
    }
    cache.set(sig, result);
    return { ...result, cached: false };
  };

  const record = (round: number, tool: string, detail: string, result: { ok: boolean; output: string }) => {
    steps.push({ tool, detail, output: result.output, ok: result.ok });
    emit({ type: "observation", step: round, tool, output: result.output, ok: result.ok });
    const short = result.output.length > 550 ? result.output.slice(0, 550) + "…" : result.output;
    history.push(`Round ${round}: ${tool}(${detail})\nResult: ${short}`);
  };

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    if (timeLeft() < 4000) {
      const summary = honestPartial(steps, "I hit the time limit for a single task.");
      emit({ type: "final", summary, ok: false });
      return { ok: false, summary, steps };
    }

    const decision = await decideWithRetry(goal, history.join("\n\n"), ctx.userLocation, Math.min(decideTimeoutMs, timeLeft()));
    if (!decision || !decision.tool) {
      const summary = steps.some((s) => s.ok)
        ? honestPartial(steps, "The planner stopped responding mid-task.")
        : "The language models are unavailable right now, so I couldn't plan a step. Try again in a moment.";
      emit({ type: "final", summary, ok: false });
      return { ok: false, summary, steps };
    }

    if (decision.tool === "finish") {
      // A "done" that skipped an explicit verb is not done — nudge once.
      const missing = missingVerbs(goal, steps);
      if (missing.length && !nudged && round < MAX_ROUNDS && timeLeft() > 8000) {
        nudged = true;
        emit({ type: "thought", text: `Not finished yet — ${missing.join(", ")} still hasn't happened.` });
        history.push(
          `Round ${round}: You tried to finish, but ${missing.join(", ")} has not happened yet. Do it now with a real tool call — do not claim it in prose.`
        );
        continue;
      }
      const summary = decision.summary?.trim() || honestPartial(steps, "The goal was reported complete.");
      const ok = missing.length === 0;
      const finalSummary = ok
        ? summary
        : `${summary}\n\n**Not done:** ${missing.join("; ")}.`;
      emit({ type: "final", summary: finalSummary, ok });
      return { ok, summary: finalSummary, steps };
    }

    if (decision.tool === "batch") {
      const calls = Array.isArray(decision.args?.calls) ? decision.args.calls.slice(0, 3) : [];
      const safe = calls.filter((c: any) => c && typeof c.tool === "string");
      if (!safe.length) {
        history.push(`Round ${round}: batch needs a "calls" array — call one tool instead.`);
        continue;
      }
      if (decision.thought) emit({ type: "thought", text: decision.thought });
      emit({ type: "action", step: round, tool: "batch", detail: `${safe.length} lookups at once` });
      // Independent lookups have no order between them — run them together.
      const canParallel = safe.every((c: any) => READ_ONLY_TOOLS.has(String(c.tool).toLowerCase()));
      const results = canParallel
        ? await Promise.all(safe.map((c: any) => runOne(String(c.tool).toLowerCase(), c.args || {})))
        : await (async () => {
            const out: Array<{ ok: boolean; output: string; cached: boolean }> = [];
            for (const c of safe) out.push(await runOne(String(c.tool).toLowerCase(), c.args || {}));
            return out;
          })();
      safe.forEach((c: any, i: number) => {
        const tool = String(c.tool).toLowerCase();
        record(round, tool, describeArgs(tool, c.args || {}), results[i]);
      });
      continue;
    }

    if (decision.thought) emit({ type: "thought", text: decision.thought });

    const detail = describeArgs(decision.tool, decision.args || {});
    const sig = cacheSignature(decision.tool, decision.args || {});
    if (cache.has(sig)) {
      repeats += 1;
      const cached = cache.get(sig)!;
      emit({ type: "action", step: round, tool: decision.tool, detail: `${detail} (already done)` });
      record(round, decision.tool, detail, cached);
      history.push(`Round ${round}: you repeated an earlier step, so the saved result was reused. Do something different or finish.`);
      if (repeats >= 2) {
        const summary = honestPartial(steps, "I was repeating the same step instead of making progress.");
        emit({ type: "final", summary, ok: false });
        return { ok: false, summary, steps };
      }
      continue;
    }

    emit({ type: "action", step: round, tool: decision.tool, detail });
    const result = await runOne(decision.tool, decision.args || {});
    record(round, decision.tool, detail, result);
  }

  const summary = honestPartial(steps, "I ran out of steps before the goal was fully confirmed.");
  emit({ type: "final", summary, ok: false });
  return { ok: false, summary, steps };
}
