import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { routeCommand } from "@/lib/telegram/commands";
import { applyReplyPlan } from "@/lib/telegram/handleInbound";
import { getAllowedChatIds } from "@/lib/telegram";
import { playSpotifyTrack, spotifyTrackRequest } from "@/lib/os/spotifyTrack";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Work = { id: string; text: string };
type Worker = (work: Work | null) => void;
type Finish = (reply: string | null) => void;
const root = globalThis as typeof globalThis & {
  phoneDesktop?: { waiting: Set<Worker>; running: Map<string, Finish> };
};
const desktop = root.phoneDesktop ??= { waiting: new Set<Worker>(), running: new Map<string, Finish>() };

const orbs = new Set<Worker>();

// The desktop command bar and overlay may both be open. Hand each request
// to one mounted command bar and never replay a timed-out side effect.
function waitForWork(signal: AbortSignal, waiting = desktop.waiting) {
  return new Promise<Work | null>(resolve => {
    const finish: Worker = work => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      waiting.delete(finish);
      resolve(work);
    };
    const abort = () => finish(null);
    const timer = setTimeout(abort, 22000);
    waiting.add(finish);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

function askDesktop(text: string, waiting = desktop.waiting): Promise<string | null> | null {
  const worker = waiting.values().next().value;
  if (!worker) return null;
  return new Promise(resolve => {
    const id = randomUUID();
    const timer = setTimeout(() => {
      desktop.running.delete(id);
      resolve("Jarvis hasn’t finished yet. Check the laptop before repeating the request.");
    }, 90000);
    desktop.running.set(id, reply => {
      clearTimeout(timer);
      desktop.running.delete(id);
      resolve(reply);
    });
    worker({ id, text });
  });
}

const answer = (reply: string, extra = {}) => NextResponse.json({ reply, ...extra });

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  if (body?.type === "orb-wait") return NextResponse.json({ work: await waitForWork(req.signal, orbs) });
  if (body?.type === "wait") return NextResponse.json({ work: await waitForWork(req.signal) });
  if (body?.type === "finish") {
    const finish = desktop.running.get(body.id);
    finish?.(typeof body.reply === "string" ? body.reply.slice(0, 12000) : null);
    return NextResponse.json({ accepted: !!finish });
  }
  // Only the local broker submits work. Desktop pages can claim it and reply.
  if (req.headers.has("origin") || req.headers.has("sec-fetch-site") || typeof body?.text !== "string") {
    return new Response(null, { status: 403 });
  }
  const text = body.text.trim().slice(0, 2000).replace(/^(?:hey\s+)?jarvis[,\s]+/i, "");
  if (body.target === "orb") {
    if (!text.trim()) return answer("Say your command after Jarvis.", { problem: true });
    const pending = askDesktop(text, orbs);
    if (!pending) return answer("The desktop Orb isn't listening for phone requests. Start the Orb on your laptop or wait a moment and try again.", { problem: true });
    const reply = await pending;
    return reply ? answer(reply) : answer("No confirmed response. Check the desktop Orb before repeating this command.", { problem: true });
  }
  const track = spotifyTrackRequest(text);
  if (track) return answer(await playSpotifyTrack(track));
  if (/^(?:show (?:me )?(?:my |the )?(?:laptop |desktop )?screen|live view|\/(?:shot|screenshot)|take a screenshot)[.!]?$/i.test(text)) {
    return answer("Opening your live screen.", { view: "view" });
  }
  const ids = [...getAllowedChatIds()];
  const chatId = ids.length === 1 ? ids[0] : 0;
  const command = text.replace(/^(?:show |list )?(?:my )?tasks[.?]?$/i, "/tasks")
    .replace(/^(?:add|create) (?:a )?task(?: to)?\s+/i, "/task ")
    .replace(/^remind me (in |at |tomorrow\b)/i, "/remind $1")
    .replace(/^remind me to (.+) (in \d+ (?:minutes?|hours?|mins?|hrs?))$/i, "/remind $2 $1")
    .replace(/^show (?:my )?reminders[.?]?$/i, "/reminders")
    .replace(/^show (?:my )?clipboard[.?]?$/i, "/clip")
    .replace(/^show (?:my )?macros[.?]?$/i, "/macros");
  if (!chatId && /^\/(?:remind\w*|cancel|whereami|loc|whoami)\b/i.test(command)) {
    return answer("This command uses your Telegram account. Configure a single allowed chat in Jarvis on the laptop.");
  }
  const plan = await routeCommand(chatId, command);
  const action = String(plan.payload?.command || plan.payload?.action || "");
  const params = plan.payload?.params as Record<string, string> | undefined;
  if (plan.kind === "confirm_destructive" || ["shutdown", "restart", "lock", "sleep"].includes(action)) {
    return answer("Confirm the power action on your phone.", { power: action });
  }
  if (["shot", "screenshot"].includes(action)) return answer("Opening your live screen.", { view: "view" });
  if (plan.kind === "research") {
    const result = await fetch(new URL("/api/research", req.url), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: plan.payload?.query }),
    });
    return answer(result.ok ? "Research started. Open Reports in Jarvis on your laptop to follow the results." : "Research couldn’t start. Check the research provider in Jarvis.");
  }
  // Never interpolate arbitrary phone input into the OS command route.
  if (["open_app", "kill_app"].includes(action) && !/^[\p{L}\d ._-]{1,80}$/u.test(params?.app || ""))
    return answer("Use the app name only, or give a complete https link.");
  if (["open_url", "open_path"].includes(action) && /["%\r\n]/.test(params?.url || ""))
    return answer("Please use a plain address or file path without quotes.");
  // Well-known web apps executed via open_url when the desktop command bar isn't actively polling.
  const WEB_APP_URLS: Record<string, string> = {
    youtube: "https://www.youtube.com",
    yt: "https://www.youtube.com",
    gmail: "https://mail.google.com",
    github: "https://github.com",
    netflix: "https://www.netflix.com",
    amazon: "https://www.amazon.in",
    google: "https://www.google.com",
    maps: "https://maps.google.com",
    "google maps": "https://maps.google.com",
    reddit: "https://www.reddit.com",
    linkedin: "https://www.linkedin.com",
    calendar: "https://calendar.google.com",
    "google calendar": "https://calendar.google.com",
    news: "https://news.google.com",
    weather: "https://www.google.com/search?q=weather",
    instagram: "https://www.instagram.com",
    twitter: "https://x.com",
    x: "https://x.com",
    chatgpt: "https://chatgpt.com",
    "whatsapp web": "https://web.whatsapp.com",
    stackoverflow: "https://stackoverflow.com",
  };
  const ytSearch = text.match(/^(?:open youtube and (?:search|find|look up|play)|search youtube for|youtube search(?: for)?)\s+(.+)$/i);
  if (ytSearch) {
    const q = ytSearch[1].trim().slice(0, 160);
    const ytPlan = {
      kind: "execute_os" as const,
      payload: { command: "open_url", params: { url: `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}` } },
    };
    const result = await applyReplyPlan(ytPlan, {
      channel: "phone", chatId, inboundRowId: "", inboundTelegramMsgId: null,
      sendTyping: async () => {}, sendReply: async () => [],
      sendVoice: async () => {}, sendFile: async () => {}, editLastProgress: async () => {},
    });
    return answer(
      result.replyText
        ? `Opened YouTube search for ${q}.`
        : (result.error || `Couldn't open YouTube search for ${q}.`)
    );
  }
  const open = action === "open_app" && !command.startsWith("/");
  let effectivePlan = plan;
  if (plan.kind === "chat") {
    const reply = await askDesktop(text);
    if (reply) return answer(reply);
    return NextResponse.json({ chat: true });
  }
  if (open) {
    const reply = await askDesktop(text);
    if (reply) return answer(reply);
    const webKey = String(params?.app || "").trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(WEB_APP_URLS, webKey)) {
      effectivePlan = {
        kind: "execute_os",
        payload: { command: "open_url", params: { url: WEB_APP_URLS[webKey] } },
      };
    }
  }
  const result = await applyReplyPlan(effectivePlan, {
    channel: "phone", chatId, inboundRowId: "", inboundTelegramMsgId: null,
    sendTyping: async () => {}, sendReply: async () => [],
    sendVoice: async () => {}, sendFile: async () => {}, editLastProgress: async () => {},
  });
  return answer((result.replyText || result.error || "No result received. Check Jarvis on the laptop.")
    .replace(/<\/?(?:b|i|code|pre)>/gi, ""));
}
