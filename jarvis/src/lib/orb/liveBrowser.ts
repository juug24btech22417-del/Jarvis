// Live browser bridge for the desktop orb.
//
// Attaches to the user's Chrome over the DevTools port opened by
// launch-jarvis-browser.bat (9222) and gives the orb three things:
//   - awareness   what page/tab is open, what text is selected, what fits it
//   - answers     questions about this page and across all open tabs
//   - actions     click / type / press / select / open tab / back, with a blue
//                 highlight preview and a confirm gate for risky steps
//
// Every function degrades to { attached: false } when no debuggable browser
// is running, so the orb keeps working as before.

import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { agentLlm, parseJsonLoose } from "@/lib/agent/llm";
import { getWinHelper } from "@/lib/synapse/winHelper";

const PORT = Number(process.env.JARVIS_CHROME_DEBUG_PORT) || 9222;
const ENDPOINT = `http://127.0.0.1:${PORT}`;
const MAX_TEXT = 12_000;

// ── Connection (one per server process, auto-reconnect) ─────────────────────

type LiveState = {
  browser: Browser | null;
  connecting: Promise<Browser | null> | null;
  lastFail: number;
  lastActiveUrl: string;
  lastUiaAt: number;
  lastUiaText: string;
  plans: Map<string, PendingPlan>;
  tabLog: Array<{ url: string; title: string; ts: number }>;
  tabLogLoaded: boolean;
  tabLogSavedAt: number;
};

type PendingPlan = {
  pageUrl: string;
  steps: PlanStep[];
  risk: "low" | "high";
  summary: string;
  createdAt: number;
};

const g = globalThis as unknown as { __jarvisLiveBrowser?: LiveState };
const state: LiveState =
  g.__jarvisLiveBrowser ??
  (g.__jarvisLiveBrowser = {
    browser: null,
    connecting: null,
    lastFail: 0,
    lastActiveUrl: "",
    lastUiaAt: 0,
    lastUiaText: "",
    plans: new Map(),
    tabLog: [],
    tabLogLoaded: false,
    tabLogSavedAt: 0,
  });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function portUp(): Promise<boolean> {
  try {
    const res = await fetch(`${ENDPOINT}/json/version`, { cache: "no-store", signal: AbortSignal.timeout(900) });
    return res.ok;
  } catch {
    return false;
  }
}

async function liveBrowser(): Promise<Browser | null> {
  if (state.browser && state.browser.isConnected()) return state.browser;
  state.browser = null;
  if (state.connecting) return state.connecting;
  if (Date.now() - state.lastFail < 1200) return null;
  const connecting = (async () => {
    try {
      if (!(await portUp())) {
        state.lastFail = Date.now();
        return null;
      }
      const browser = await chromium.connectOverCDP(ENDPOINT, { timeout: 4500 });
      browser.on("disconnected", () => {
        if (state.browser === browser) state.browser = null;
      });
      state.browser = browser;
      return browser;
    } catch {
      state.lastFail = Date.now();
      return null;
    } finally {
      state.connecting = null;
    }
  })();
  state.connecting = connecting;
  return connecting;
}

const isWebUrl = (u: string) => /^https?:\/\//i.test(u);

async function webPages(browser: Browser): Promise<Page[]> {
  const out: Page[] = [];
  for (const ctx of browser.contexts()) {
    for (const page of ctx.pages()) {
      try {
        if (!page.isClosed() && isWebUrl(page.url())) out.push(page);
      } catch {
        /* closing page */
      }
    }
  }
  return out;
}

async function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Chrome's own target list is ordered by most recent activation, so its first
 * page target is the tab the user is actually looking at. This is more reliable
 * than document.visibilityState, which can report several tabs as visible when
 * DevTools clients are attached.
 */
async function devtoolsActiveUrl(): Promise<string> {
  try {
    const res = await fetch(`${ENDPOINT}/json/list`, { cache: "no-store", signal: AbortSignal.timeout(800) });
    if (!res.ok) return "";
    const list = (await res.json()) as Array<{ type?: string; url?: string }>;
    const first = list.find((t) => t.type === "page" && isWebUrl(String(t.url || "")));
    return first?.url || "";
  } catch {
    return "";
  }
}

/** Which open tab is in front: Chrome's tab order first, then focus/visibility. */
async function pickActivePage(pages: Page[]): Promise<Page | null> {
  if (!pages.length) return null;
  const ordered = await devtoolsActiveUrl();
  if (ordered) {
    const front = pages.find((p) => p.url() === ordered);
    if (front) {
      state.lastActiveUrl = ordered;
      return front;
    }
  }
  const flags = await Promise.all(
    pages.map((page) =>
      withTimeout(
        page.evaluate(() => ({
          visible: document.visibilityState === "visible",
          focused: document.hasFocus(),
          url: location.href,
        })),
        1200,
        { visible: false, focused: false, url: page.url() }
      )
    )
  );
  const focusedIdx = flags.findIndex((f) => f.focused);
  if (focusedIdx >= 0) {
    state.lastActiveUrl = flags[focusedIdx].url;
    return pages[focusedIdx];
  }
  const visible = flags.map((f, i) => ({ ...f, i })).filter((f) => f.visible);
  if (visible.length === 1) {
    state.lastActiveUrl = visible[0].url;
    return pages[visible[0].i];
  }
  if (visible.length > 1) {
    const known = visible.find((f) => f.url === state.lastActiveUrl);
    const pick = known ?? visible[0];
    state.lastActiveUrl = pick.url;
    return pages[pick.i];
  }
  // All tabs are in unfocused windows. Keep the previous choice if it exists.
  const prev = pages.find((p) => p.url() === state.lastActiveUrl);
  if (prev) return prev;
  const first = pages[pages.length - 1];
  state.lastActiveUrl = first.url();
  return first;
}

// ── Page snapshot (readable content, selection, focused field, form count) ───

type RawSnapshot = {
  title: string;
  url: string;
  description: string;
  text: string;
  headings: string[];
  selection: string;
  focus: { tag: string; type: string; label: string; editable: boolean } | null;
  formFields: number;
};

async function snapshotPage(page: Page, maxText = MAX_TEXT): Promise<RawSnapshot | null> {
  return withTimeout(
    page.evaluate((cap) => {
      const clean = (s: string) =>
        String(s || "")
          .replace(/\u00a0/g, " ")
          .replace(/[ \t]+/g, " ")
          .replace(/\n\s*\n+/g, "\n")
          .trim();
      let root: Element | null = document.querySelector(
        'article, main, [role="main"], #mw-content-text, .post-content, .article-body, .entry-content, .markdown-body'
      );
      if (!root || (root.textContent || "").trim().length < 200) root = document.body;
      let text = "";
      if (root) {
        const clone = root.cloneNode(true) as HTMLElement;
        clone
          .querySelectorAll(
            "script,style,noscript,svg,canvas,iframe,nav,footer,header,aside,form,button,select,textarea,[aria-hidden='true'],video,audio"
          )
          .forEach((n) => n.remove());
        text = clean((clone as HTMLElement).innerText || clone.textContent || "");
      }
      const headings: string[] = [];
      document.querySelectorAll("h1,h2,h3").forEach((h) => {
        const t = clean((h as HTMLElement).innerText || h.textContent || "").slice(0, 140);
        if (t && headings.length < 12 && !headings.includes(t)) {
          const r = h.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) headings.push(t);
        }
      });
      const ae = document.activeElement as HTMLElement | null;
      const sel = (() => {
        const a = ae as HTMLInputElement | HTMLTextAreaElement | null;
        if (a && (a.tagName === "TEXTAREA" || a.tagName === "INPUT")) {
          try {
            if (typeof a.selectionStart === "number" && typeof a.selectionEnd === "number" && a.selectionEnd > a.selectionStart) {
              return a.value.slice(a.selectionStart, a.selectionEnd);
            }
          } catch {
            /* input types without selection */
          }
        }
        return window.getSelection?.()?.toString() || "";
      })();
      let focus: RawSnapshot["focus"] = null;
      if (ae && ae !== document.body) {
        const tag = ae.tagName.toLowerCase();
        const editable = tag === "input" || tag === "textarea" || ae.isContentEditable;
        if (editable) {
          focus = {
            tag,
            type: (ae.getAttribute("type") || "").toLowerCase(),
            label: (
              ae.getAttribute("aria-label") ||
              ae.getAttribute("placeholder") ||
              ae.getAttribute("name") ||
              ae.getAttribute("id") ||
              ""
            ).slice(0, 80),
            editable: true,
          };
        }
      }
      const description =
        document.querySelector('meta[name="description"]')?.getAttribute("content") ||
        document.querySelector('meta[property="og:description"]')?.getAttribute("content") ||
        "";
      const formFields = document.querySelectorAll(
        "input:not([type=hidden]):not([type=submit]):not([type=button]), textarea, select"
      ).length;
      return {
        title: document.title || "",
        url: location.href,
        description: clean(description).slice(0, 300),
        text: text.slice(0, cap),
        headings,
        selection: clean(sel).slice(0, 2000),
        focus,
        formFields,
      };
    }, maxText),
    6000,
    null
  );
}

// ── Page classification + suggestions ───────────────────────────────────────

export type SuggestKind = "ask" | "selection" | "cross" | "action";
export type Suggestion = {
  id: string;
  label: string;
  prompt: string;
  kind: SuggestKind;
  action?: string;
};

type PageType = "video" | "search" | "product" | "checkout" | "form" | "article" | "generic";

function classify(url: string, text: string, formFields: number): PageType {
  let host = "";
  let path = "";
  try {
    const u = new URL(url);
    host = u.hostname.toLowerCase();
    path = u.pathname.toLowerCase();
  } catch {
    /* ignore */
  }
  if (/(^|\.)(youtube\.com|youtu\.be|vimeo\.com|netflix\.com|twitch\.tv)$/.test(host) || /\/(watch|shorts)\b/.test(path)) {
    return "video";
  }
  if (/(^|\.)(google|bing|duckduckgo|yahoo)\.\w+$/.test(host) && /(search|\/q=|\?q=)/i.test(url)) return "search";
  if (/\b(checkout|payment|pay now|order summary|place order|billing address)\b/i.test(text) || /\/(checkout|payment|cart)\b/.test(path)) {
    return "checkout";
  }
  if (/(^|\.)(amazon|flipkart|ebay|myntra|ajio|meesho|croma|reliancedigital)\.\w+$/.test(host) || /\/(dp|product|p|item)\//.test(path)) {
    return "product";
  }
  if (text.length > 1600) return "article";
  if (formFields >= 3) return "form";
  if (text.length > 900) return "article";
  return "generic";
}

const SELECTION_SUGGESTIONS: Array<{ action: string; label: string }> = [
  { action: "explain", label: "Explain" },
  { action: "translate", label: "Translate" },
  { action: "shorten", label: "Shorten" },
  { action: "fix", label: "Fix grammar" },
  { action: "reply", label: "Reply" },
];

function buildSuggestions(opts: {
  pageType: PageType;
  tabCount: number;
  hasSelection: boolean;
}): Suggestion[] {
  const { pageType, tabCount, hasSelection } = opts;
  if (hasSelection) return [];
  const out: Suggestion[] = [];
  const ask = (id: string, label: string, prompt: string): Suggestion => ({ id, label, prompt, kind: "ask" });
  if (pageType === "video") {
    out.push(ask("summarise", "Summarise this page", "Summarise what this page is about in a few short points."));
    out.push(ask("keypoints", "Key points", "Give the key points of this page or video: title, channel/source, and what it covers."));
  } else if (pageType === "search") {
    out.push(ask("compare", "Compare top results", "Compare the top results on this search page: what each one offers and which is the best match."));
    out.push(ask("summarise-results", "Summarise results", "Summarise what these search results say."));
  } else if (pageType === "product") {
    out.push(ask("deal", "Is this a good deal?", "Look at this product page: name, price, rating and key details. Say if it looks like a good deal and why."));
    out.push(ask("summarise", "Summarise this page", "Summarise this product page: what it is, price, ratings and main pros or cons visible on the page."));
  } else if (pageType === "checkout") {
    out.push(ask("total", "Check the total", "Read this checkout page and list the items, price, fees, taxes and final total. Point out anything unusual."));
    out.push(ask("safe", "Check before paying", "Is anything on this checkout page unusual or risky? Mention seller, total, return policy and payment method visible on the page."));
  } else if (pageType === "form") {
    out.push(ask("form", "What does this form need?", "Explain what this form asks for and what I need to fill in."));
    out.push({ id: "fill", label: "Fill this form", prompt: "Fill this form with sensible details from the page", kind: "action" });
  } else if (pageType === "article") {
    out.push(ask("summarise", "Summarise this page", "Summarise this page in a few short points."));
    out.push(ask("simple", "Explain simply", "Explain this page in simple words, like I have five minutes."));
  } else {
    out.push(ask("summarise", "Summarise this page", "Summarise this page in a few short points."));
    out.push(ask("explain", "Explain this page", "Explain what this page is about and what I can do here."));
  }
  if (tabCount >= 2) {
    out.push({
      id: "tabs",
      label: "Compare tabs",
      prompt: "Compare my open tabs and tell me what each one is about.",
      kind: "cross",
    });
  } else if (out.length < 3) {
    out.push(ask("keypoints", "Key points", "Give me the key points from this page."));
  }
  return out.slice(0, 3);
}

// ── Selection in any app (Windows UIA) ──────────────────────────────────────

async function uiaSelection(): Promise<string> {
  if (process.platform !== "win32") return "";
  const now = Date.now();
  if (now - state.lastUiaAt < 900) return state.lastUiaText;
  state.lastUiaAt = now;
  let text = "";
  try {
    const pending = getWinHelper()
      .request<{ text?: string }>("get_selection", {}, 4000)
      .catch(() => null);
    const res = await Promise.race([pending, sleep(950).then(() => null)]);
    text = String(res?.text || "").replace(/\s+/g, " ").trim().slice(0, 1200);
  } catch {
    text = "";
  }
  state.lastUiaText = text;
  return text;
}

// ── Awareness payload ───────────────────────────────────────────────────────

export type AwarenessTab = { index: number; title: string; url: string; active: boolean; host: string };

export type Awareness = {
  attached: boolean;
  tab: (AwarenessTab & { pageType: PageType; headings: string[]; formFields: number }) | null;
  tabs: AwarenessTab[];
  selection: { text: string; source: "page" | "app" | "" };
  suggestions: Suggestion[];
};

// ── Tab history: what the user was reading, and when ────────────────────────

const TAB_LOG_FILE = path.join(process.cwd(), ".jarvis-tab-history.json");
const TAB_LOG_MAX = 1500;

function loadTabLog(): Array<{ url: string; title: string; ts: number }> {
  if (state.tabLogLoaded && Array.isArray(state.tabLog)) return state.tabLog;
  state.tabLogLoaded = true;
  state.tabLog = Array.isArray(state.tabLog) ? state.tabLog : [];
  try {
    const raw = JSON.parse(fs.readFileSync(TAB_LOG_FILE, "utf8"));
    if (Array.isArray(raw)) {
      state.tabLog = raw
        .filter((e) => e && typeof e.url === "string" && typeof e.ts === "number")
        .map((e) => ({ url: String(e.url), title: String(e.title || e.url), ts: Number(e.ts) }))
        .slice(-TAB_LOG_MAX);
    }
  } catch {
    /* first run */
  }
  return state.tabLog;
}

function recordTabVisit(url: string, title: string) {
  if (!isWebUrl(url)) return;
  const log = loadTabLog();
  const now = Date.now();
  const last = log[log.length - 1];
  if (last && last.url === url) {
    last.ts = now;
    if (title) last.title = title;
  } else {
    log.push({ url, title: title || url, ts: now });
    if (log.length > TAB_LOG_MAX) log.splice(0, log.length - TAB_LOG_MAX);
  }
  if (now - state.tabLogSavedAt > 12_000) {
    state.tabLogSavedAt = now;
    try {
      fs.writeFileSync(TAB_LOG_FILE, JSON.stringify(log));
    } catch {
      /* read-only folder */
    }
  }
}

/** When was "2 hours ago", "yesterday", "last night", "this morning"… */
function parseReadingTime(text: string): number | null {
  const now = Date.now();
  const m = text.match(/\b(\d+|an?|one|half\s+an?|a\s+couple(?:\s+of)?)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)\s+ago\b/i);
  if (m) {
    const n = /\d+/.test(m[1]) ? Number(m[1].match(/\d+/)![0]) : /half/i.test(m[1]) ? 0.5 : /couple/i.test(m[1]) ? 2 : 1;
    const unit = m[2].toLowerCase();
    const ms = unit.startsWith("h") ? 3_600_000 : unit.startsWith("m") ? 60_000 : 1000;
    return now - n * ms;
  }
  if (/\bjust now\b|\ba moment ago\b|\bmoments ago\b/i.test(text)) return now;
  if (/\byesterday\b/i.test(text)) {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    d.setHours(15, 0, 0, 0);
    return d.getTime();
  }
  if (/\blast night\b/i.test(text)) {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    d.setHours(22, 0, 0, 0);
    return d.getTime();
  }
  const part = text.match(/\b(?:this|last)\s+(morning|afternoon|evening)\b/i);
  if (part) {
    const d = new Date();
    if (/last/i.test(part[0])) d.setDate(d.getDate() - 1);
    d.setHours(part[1].toLowerCase() === "morning" ? 9 : part[1].toLowerCase() === "afternoon" ? 14 : 19, 0, 0, 0);
    return d.getTime();
  }
  return null;
}

export async function getAwareness(): Promise<Awareness> {
  const browser = await liveBrowser();
  if (!browser) {
    const sel = await uiaSelection();
    return {
      attached: false,
      tab: null,
      tabs: [],
      selection: sel ? { text: sel, source: "app" } : { text: "", source: "" },
      suggestions: [],
    };
  }
  const pages = await webPages(browser);
  const active = await pickActivePage(pages);
  if (!active) {
    const sel = await uiaSelection();
    return {
      attached: false,
      tab: null,
      tabs: [],
      selection: sel ? { text: sel, source: "app" } : { text: "", source: "" },
      suggestions: [],
    };
  }
  const tabs: AwarenessTab[] = await Promise.all(
    pages.map(async (p, i) => {
      let title = "";
      try {
        title = await withTimeout(p.title(), 700, "");
      } catch {
        /* ignore */
      }
      let host = "";
      try {
        host = new URL(p.url()).hostname.replace(/^www\./, "");
      } catch {
        /* ignore */
      }
      return { index: i + 1, title: title || p.url(), url: p.url(), active: p === active, host };
    })
  );
  const snap = await snapshotPage(active);
  if (!snap) {
    return {
      attached: true,
      tab: null,
      tabs,
      selection: { text: "", source: "" },
      suggestions: [],
    };
  }
  const pageType = classify(snap.url, snap.text, snap.formFields);
  let selection = snap.selection;
  let source: "page" | "app" | "" = selection ? "page" : "";
  if (!selection) {
    selection = await uiaSelection();
    if (selection) source = "app";
  }
  const activeTab = tabs.find((t) => t.active);
  recordTabVisit(snap.url, snap.title || activeTab?.title || "");
  const suggestions = buildSuggestions({ pageType, tabCount: pages.length, hasSelection: !!selection });
  return {
    attached: true,
    tab: {
      ...(activeTab ?? {
        index: 1,
        title: snap.title || snap.url,
        url: snap.url,
        active: true,
        host: "",
      }),
      title: snap.title || activeTab?.title || snap.url,
      url: snap.url,
      pageType,
      headings: snap.headings,
      formFields: snap.formFields,
    },
    tabs,
    selection: selection ? { text: selection, source } : { text: "", source: "" },
    suggestions,
  };
}

// ── Asking: this page and all tabs ──────────────────────────────────────────

export type PageTurn = { question: string; answer: string };

const ORB_SYSTEM = `You are JARVIS, the user's desktop companion. Answer in clear, plain sentences. No markdown headers. Keep it short unless asked for detail.`;

export async function askAboutPage(
  question: string,
  history: PageTurn[] = [],
  preferUrl?: string
): Promise<{ ok: boolean; answer?: string; error?: string; tab?: { title: string; url: string } }> {
  const browser = await liveBrowser();
  if (!browser) return { ok: false, error: "No debuggable browser is open. Start it with launch-jarvis-browser.bat." };
  const pages = await webPages(browser);
  const active = (preferUrl && pages.find((p) => p.url() === preferUrl)) || (await pickActivePage(pages));
  if (!active) return { ok: false, error: "No browser tab is open." };
  const snap = await snapshotPage(active);
  if (!snap) return { ok: false, error: "Could not read this page." };

  const prior = history
    .slice(-4)
    .map((t) => `User: ${t.question}\nJARVIS: ${t.answer}`)
    .join("\n");
  const parts: string[] = [
    `Page title: ${snap.title || "(none)"}`,
    `URL: ${snap.url}`,
  ];
  if (snap.description) parts.push(`Description: ${snap.description}`);
  if (snap.headings.length) parts.push(`Headings: ${snap.headings.join(" · ")}`);
  if (snap.selection) parts.push(`Selected text: ${snap.selection}`);
  if (snap.focus) parts.push(`Focused field: ${snap.focus.tag} "${snap.focus.label}"`);
  parts.push(`Page text:\n${snap.text.slice(0, 9000)}`);
  const system = `${ORB_SYSTEM}
The user is asking about the page open in their browser. Use the page content first. If the answer is not on the page, say so in one short phrase, then answer from general knowledge. Do not invent page details.`;
  const user = `${parts.join("\n")}${prior ? `\n\nEarlier in this page conversation:\n${prior}` : ""}\n\nQuestion: ${question}`;
  try {
    const answer = await agentLlm({
      system,
      user,
      maxTokens: 600,
      temperature: 0.2,
      timeoutMs: 30_000,
      label: "orb-page",
    });
    return { ok: true, answer: answer.trim(), tab: { title: snap.title, url: snap.url } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export type TabSummary = { index: number; title: string; url: string; host: string; active: boolean };

export async function askAcrossTabs(
  question: string
): Promise<{ ok: boolean; answer?: string; error?: string; tabs?: TabSummary[] }> {
  const browser = await liveBrowser();
  if (!browser) return { ok: false, error: "No debuggable browser is open. Start it with launch-jarvis-browser.bat." };
  const pages = await webPages(browser);
  if (!pages.length) return { ok: false, error: "No browser tabs are open." };
  const active = await pickActivePage(pages);
  const snaps = await Promise.all(pages.map((p) => snapshotPage(p, 5000)));
  const tabs: TabSummary[] = pages.map((p, i) => {
    let host = "";
    try {
      host = new URL(p.url()).hostname.replace(/^www\./, "");
    } catch {
      /* ignore */
    }
    return {
      index: i + 1,
      title: snaps[i]?.title || p.url(),
      url: p.url(),
      host,
      active: p === active,
    };
  });

  // Rank tabs by overlap with the question so big tab sets still fit the prompt.
  const words = question
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2);
  const score = (i: number) => {
    const s = snaps[i];
    if (!s) return 0;
    const hay = `${s.title} ${s.url} ${s.headings.join(" ")}`.toLowerCase();
    let n = 0;
    for (const w of words) if (hay.includes(w)) n += 2;
    const body = s.text.toLowerCase();
    for (const w of words) if (body.includes(w)) n += 1;
    return n;
  };
  const ranked = tabs.map((_, i) => ({ i, s: score(i) })).sort((a, b) => b.s - a.s);
  const chosen = new Set(ranked.slice(0, 5).map((r) => r.i));

  const blocks: string[] = [];
  for (const i of ranked) {
    if (!chosen.has(i.i)) continue;
    const s = snaps[i.i];
    const t = tabs[i.i];
    if (!s) continue;
    blocks.push(
      `[Tab ${t.index}${t.active ? ", active" : ""}] ${t.title}\nURL: ${s.url}\n${s.text.slice(0, 3800) || "(no readable text)"}`
    );
  }
  const otherList = ranked
    .filter((r) => !chosen.has(r.i))
    .map((r) => `[Tab ${tabs[r.i].index}] ${tabs[r.i].title} — ${tabs[r.i].url}`)
    .join("\n");
  const system = `${ORB_SYSTEM}
You can see all tabs open in the user's browser. Answer the question using them. Cite tabs as [Tab N] "Title" when you refer to one. If comparing, use one short line per tab, then a verdict. If the answer is not in any tab, say so briefly.`;
  const user = `Question: ${question}\n\nOpen tabs:\n${blocks.join("\n\n")}${otherList ? `\n\nOther open tabs (title and URL only):\n${otherList}` : ""}`;
  try {
    const answer = await agentLlm({
      system,
      user,
      maxTokens: 650,
      temperature: 0.2,
      timeoutMs: 35_000,
      label: "orb-tabs",
    });
    return { ok: true, answer: answer.trim(), tabs };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// ── Selection actions (works anywhere: page selection or any app's selection) ─

export type SelectionAction = "explain" | "translate" | "shorten" | "fix" | "reply" | "fix_code" | "explain_code";

const SELECTION_PROMPTS: Record<SelectionAction, string> = {
  fix_code:
    "Fix the code. Correct syntax errors, bugs and clear mistakes. Keep the same language and the author's intent. Output only the corrected code, no explanations, no markdown fences.",
  explain_code:
    "Explain what this code does in 2-4 short lines. Then point out any bugs or mistakes you notice, if any.",
  explain: "Explain the selected text simply in 2-4 short lines. Give a tiny example if it helps.",
  translate:
    "Translate the selected text. If it is not English, translate to clear English. If it is already English, translate to Hindi in Devanagari. Output only the translation.",
  shorten: "Rewrite the selected text shorter. Keep the full meaning and tone. Output only the rewritten text.",
  fix: "Fix grammar, spelling and punctuation in the selected text. Keep the meaning and voice. Output only the corrected text.",
  reply: "Write a short, natural reply to the selected message. Match the sender's tone. Output only the reply text.",
};

export async function runSelectionAction(
  action: SelectionAction,
  text: string,
  context?: { title?: string; url?: string }
): Promise<{ ok: boolean; text?: string; error?: string }> {
  const clean = String(text || "").trim().slice(0, 6000);
  if (!clean) return { ok: false, error: "No text is selected." };
  if (!(action in SELECTION_PROMPTS)) return { ok: false, error: "Unknown selection action." };
  const ctx = context?.title ? `The text comes from: ${context.title}${context.url ? ` (${context.url})` : ""}.` : "";
  try {
    const out = await agentLlm({
      system: `${ORB_SYSTEM} ${SELECTION_PROMPTS[action]} ${ctx}`,
      user: clean,
      maxTokens: action === "translate" ? 900 : 500,
      temperature: 0.2,
      timeoutMs: 25_000,
      label: "orb-selection",
    });
    return { ok: true, text: out.trim() };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Open one or more links as new tabs in the debuggable browser. */
export async function openUrls(
  urls: string[]
): Promise<{ ok: boolean; opened?: number; attached?: boolean; error?: string }> {
  const clean = Array.from(
    new Set(
      urls
        .map((u) => String(u || "").trim())
        .map((u) => (/^www\./i.test(u) ? `https://${u}` : u))
        .filter((u) => /^https?:\/\//i.test(u))
    )
  ).slice(0, 5);
  if (!clean.length) return { ok: false, error: "No links to open." };
  const browser = await liveBrowser();
  if (!browser) return { ok: false, attached: false, error: "No debuggable browser is open." };
  const pages = await webPages(browser);
  const active = await pickActivePage(pages);
  if (!active) return { ok: false, attached: false, error: "No browser tab is open." };
  let opened = 0;
  for (const url of clean) {
    try {
      const fresh = await active.context().newPage();
      await fresh.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => {});
      opened++;
    } catch {
      /* skip this link */
    }
  }
  return opened
    ? { ok: true, opened, attached: true }
    : { ok: false, attached: true, error: "Could not open the link." };
}

/** Write text straight back where the user selected or copied from on the page.
 *  With `original`, only a field/selection that actually holds the copied text
 *  is touched — never an unrelated focused field (like an agent's command bar). */
export async function insertIntoPage(
  text: string,
  tabUrl?: string,
  original?: string
): Promise<{ ok: boolean; method?: string; error?: string }> {
  const browser = await liveBrowser();
  if (!browser) {
    return { ok: false, error: "No editable browser tab is open. The result is on your clipboard — press Ctrl+V." };
  }
  const pages = await webPages(browser);
  const page = (tabUrl && pages.find((p) => p.url() === tabUrl)) || (await pickActivePage(pages));
  if (!page) {
    return { ok: false, error: "No browser tab is open. The result is on your clipboard — press Ctrl+V." };
  }
  try {
    const res = await withTimeout(
      page.evaluate(
        ({ text: value, original: orig }) => {
          const isEditableField = (el: Element | null): el is HTMLInputElement | HTMLTextAreaElement =>
            !!el &&
            (el.tagName === "TEXTAREA" ||
              (el.tagName === "INPUT" &&
                !/^(?:checkbox|radio|file|submit|button|range|color|hidden)$/i.test((el as HTMLInputElement).type || "text")));
          const clean = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
          const o = clean(orig);
          const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          // Find the copied text inside a field value (exact, then case-insensitive, then space-flexible).
          const findSpan = (v: string, needle: string): [number, number] | null => {
            if (!needle) return null;
            let i = v.indexOf(needle);
            if (i >= 0) return [i, i + needle.length];
            i = v.toLowerCase().indexOf(needle.toLowerCase());
            if (i >= 0) return [i, i + needle.length];
            try {
              const re = new RegExp(needle.trim().split(/\s+/).map(esc).join("\\s+"), "i");
              const m = re.exec(v);
              if (m) return [m.index, m.index + m[0].length];
            } catch {
              /* ignore */
            }
            return null;
          };
          const selectionOf = (el: HTMLInputElement | HTMLTextAreaElement) => {
            try {
              if (typeof el.selectionStart === "number" && typeof el.selectionEnd === "number" && el.selectionEnd > el.selectionStart) {
                return { s: el.selectionStart, e: el.selectionEnd, text: el.value.slice(el.selectionStart, el.selectionEnd) };
              }
            } catch {
              /* no selection support */
            }
            return null;
          };
          const selMatches = (sel: string) => {
            const x = clean(sel);
            return !!x && !!o && (x === o || x.includes(o) || o.includes(x));
          };
          // Use the native value setter and dispatch `input` so plain fields AND
          // React/Vue controlled fields both see the change.
          const put = (el: HTMLInputElement | HTMLTextAreaElement, next: string, caret: number) => {
            const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
            if (setter) setter.call(el, next);
            else el.value = next;
            try {
              el.setSelectionRange(caret, caret);
            } catch {
              /* type without caret support */
            }
            el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
          };
          const replaceIn = (el: HTMLInputElement | HTMLTextAreaElement, start: number, end: number) => {
            put(el, el.value.slice(0, start) + value + el.value.slice(end), start + value.length);
          };
          const active = document.activeElement;
          const all = Array.from(document.querySelectorAll("textarea, input")).filter(isEditableField) as Array<
            HTMLInputElement | HTMLTextAreaElement
          >;
          let field: HTMLInputElement | HTMLTextAreaElement | null = null;
          let start: number | null = null;
          let end: number | null = null;

          if (!o) {
            // No original text: behave like a normal paste at the caret.
            if (isEditableField(active)) {
              field = active;
              start = typeof active.selectionStart === "number" ? active.selectionStart : active.value.length;
              end = typeof active.selectionEnd === "number" ? active.selectionEnd : start;
            }
          } else {
            // 1) The focused field, but only when it really holds the copied text.
            if (isEditableField(active)) {
              const sel = selectionOf(active);
              if (sel && selMatches(sel.text)) {
                field = active;
                start = sel.s;
                end = sel.e;
              } else if (clean(active.value).includes(o)) {
                const span = findSpan(active.value, orig);
                if (span) {
                  field = active;
                  start = span[0];
                  end = span[1];
                }
              }
            }
            // 2) Another field with the copied selection or text (focus moved to the orb).
            if (!field) {
              for (const el of all) {
                const sel = selectionOf(el);
                if (sel && selMatches(sel.text)) {
                  field = el;
                  start = sel.s;
                  end = sel.e;
                  break;
                }
              }
              if (!field) {
                for (const el of all) {
                  if (!clean(el.value).includes(o)) continue;
                  const span = findSpan(el.value, orig);
                  if (span) {
                    field = el;
                    start = span[0];
                    end = span[1];
                    break;
                  }
                }
              }
            }
          }

          if (field) {
            field.focus?.();
            const s = start ?? field.value.length;
            const e = end ?? s;
            replaceIn(field, s, e);
            return { ok: true, method: "field" };
          }

          // 3) Contenteditable (notes, Gmail, chat boxes, editors) or a plain
          //    page selection. With `original`, the selection must match it.
          const sel = window.getSelection();
          const selText = sel ? sel.toString() : "";
          const selectionOk = !!sel && sel.rangeCount > 0 && !sel.isCollapsed && (!o || selMatches(selText));
          if (o && !selectionOk) {
            return {
              ok: false,
              error:
                "I can't insert here — the copied text isn't selected in a typing field. The result is on your clipboard — press Ctrl+V.",
            };
          }
          const anchorNode = sel?.anchorNode || null;
          const anchorEl = anchorNode ? (anchorNode.nodeType === 1 ? (anchorNode as Element) : anchorNode.parentElement) : null;
          const editableHost = (active && (active as HTMLElement).isContentEditable
            ? (active as HTMLElement)
            : anchorEl?.closest?.('[contenteditable]:not([contenteditable="false"])')) as HTMLElement | null;
          if (editableHost) {
            try {
              editableHost.focus();
            } catch {
              /* ignore */
            }
            if (sel && sel.rangeCount && !sel.isCollapsed) {
              let used = false;
              try {
                used = document.execCommand("insertText", false, value);
              } catch {
                used = false;
              }
              if (!used) {
                const r = sel.getRangeAt(0);
                r.deleteContents();
                r.insertNode(document.createTextNode(value));
                sel.collapseToEnd();
                editableHost.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
              }
            } else if (!o) {
              document.execCommand("insertText", false, value);
            } else {
              return {
                ok: false,
                error:
                  "I can't insert here — the copied text isn't selected in a typing field. The result is on your clipboard — press Ctrl+V.",
              };
            }
            return { ok: true, method: "contenteditable" };
          }
          if (sel && sel.rangeCount && !sel.isCollapsed && (!o || selMatches(selText))) {
            const r = sel.getRangeAt(0);
            r.deleteContents();
            r.insertNode(document.createTextNode(value));
            sel.collapseToEnd();
            return { ok: true, method: "selection" };
          }
          return { ok: false, error: "There is no editable place on this page. The result is on your clipboard — press Ctrl+V." };
        },
        { text, original: original || "" }
      ),
      5000,
      { ok: false, error: "The page did not respond." }
    );
    return res as { ok: boolean; method?: string; error?: string };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not insert on the page." };
  }
}

/** Insert at the caret of the focused field in the active browser tab (phone /
 *  cross-device dictation). Returns ok:false with notEditable when the page has
 *  no focused typing field, so the caller can paste into the OS app instead.
 *  When `foregroundTitle` is given (the OS foreground window's title), only
 *  that foreground browser page is used — a background debug tab must never
 *  swallow text meant for another app. */
export async function insertAtCursorInPage(text: string, foregroundTitle = "", backspaces = 0): Promise<{ ok: boolean; method?: string; notEditable?: boolean; error?: string }> {
  const browser = await liveBrowser();
  if (!browser) return { ok: false, notEditable: true, error: "No debuggable browser is open." };
  const pages = await webPages(browser);
  const page = await pickActivePage(pages);
  if (!page) return { ok: false, notEditable: true, error: "No browser tab is open." };
  if (foregroundTitle) {
    let pageTitle = "";
    try {
      pageTitle = await withTimeout(page.title(), 1200, "");
    } catch {
      pageTitle = "";
    }
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
    const ft = norm(foregroundTitle);
    const pt = norm(pageTitle);
    if (pt && ft && !ft.includes(pt) && !pt.includes(ft)) {
      return { ok: false, notEditable: true, error: "The front window is another browser window." };
    }
  }
  try {
    const res = await withTimeout(
      page.evaluate(({ value, back }: { value: string; back: number }) => {
        const active = document.activeElement as HTMLElement | null;
        const isField =
          !!active &&
          (active.tagName === "TEXTAREA" ||
            (active.tagName === "INPUT" &&
              !/^(?:checkbox|radio|file|submit|button|range|color|hidden)$/i.test((active as HTMLInputElement).type || "text")));
        if (isField) {
          const el = active as unknown as HTMLInputElement | HTMLTextAreaElement;
          let s = typeof el.selectionStart === "number" ? el.selectionStart : el.value.length;
          const e = typeof el.selectionEnd === "number" ? el.selectionEnd : s;
          if (back > 0) s = Math.max(0, s - back);
          const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
          const next = el.value.slice(0, s) + value + el.value.slice(e);
          if (setter) setter.call(el, next);
          else el.value = next;
          try {
            el.setSelectionRange(s + value.length, s + value.length);
          } catch {}
          el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
          return { ok: true, method: "field" };
        }
        if (active && active.isContentEditable) {
          active.focus();
          const sel = window.getSelection();
          if (sel && sel.rangeCount && sel.isCollapsed) {
            if (back > 0) {
              try {
                for (let i = 0; i < back; i++) {
                  sel.modify("extend", "backward", "character");
                  document.execCommand("delete");
                }
              } catch {}
            }
            let used = false;
            try {
              used = document.execCommand("insertText", false, value);
            } catch {
              used = false;
            }
            if (!used) {
              const r = sel.getRangeAt(0);
              r.insertNode(document.createTextNode(value));
              sel.collapseToEnd();
              active.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
            }
            return { ok: true, method: "contenteditable" };
          }
        }
        return { ok: false, notEditable: true };
      }, { value: text, back: backspaces }),
      4000,
      { ok: false, notEditable: true }
    );
    return res as { ok: boolean; method?: string; notEditable?: boolean; error?: string };
  } catch (e) {
    return { ok: false, notEditable: true, error: e instanceof Error ? e.message : "Could not insert on the page." };
  }
}

// ── Browser actions: plan → highlight preview → confirm → run ───────────────

export type PlanStep = {
  op: "click" | "fill" | "type" | "press" | "select" | "open_link" | "open_tab" | "back" | "scroll";
  ref?: number;
  label?: string;
  value?: string;
  key?: string;
  url?: string;
};

const RISKY_WORDS =
  /\b(pay|payment|buy|buy now|order|place order|checkout|purchase|send|post|publish|tweet|share|delete|remove|erase|log ?in|sign ?in|sign ?up|register|subscribe|book|confirm|transfer|withdraw|donate|apply)\b/i;
const RISKY_TARGET =
  /\b(pay|buy|order|checkout|purchase|send|post|publish|tweet|delete|remove|log ?in|sign ?in|sign ?up|subscribe|book|confirm|place order|complete order|transfer)\b/i;

const INTERACTIVE_JS = `(() => {
  document.querySelectorAll('[data-jv-ref]').forEach((el) => el.removeAttribute('data-jv-ref'));
  const sel = 'a[href], button, input:not([type=hidden]), textarea, select, [role="button"], [role="link"], [role="textbox"], [role="combobox"], [contenteditable="true"]';
  const refs = [];
  let n = 0;
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (r.width < 2 || r.height < 2 || st.visibility === 'hidden' || st.display === 'none') continue;
    const tag = el.tagName.toLowerCase();
    const text = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || el.innerText || el.value || el.getAttribute('alt') || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
    if (!text) continue;
    el.setAttribute('data-jv-ref', String(n));
    refs.push({ ref: n, tag, type: (el.getAttribute('type') || '').toLowerCase(), text, inView: r.top >= 0 && r.bottom <= innerHeight });
    n++;
    if (n >= 90) break;
  }
  return refs;
})()`;

type InteractiveRef = { ref: number; tag: string; type: string; text: string; inView: boolean };

const HIGHLIGHT_JS = `((refs) => {
  document.querySelectorAll('[data-jv-ring]').forEach((n) => n.remove());
  const make = (r, ghost) => {
    const d = document.createElement('div');
    d.setAttribute('data-jv-ring', ghost ? 'ghost' : 'ring');
    d.style.cssText = [
      'position:fixed', 'pointer-events:none', 'z-index:2147483646',
      'border-radius:' + (ghost ? '8px' : '10px'),
      'border:2px solid ' + (ghost ? 'rgba(10,132,255,0.55)' : '#0A84FF'),
      'background:' + (ghost ? 'transparent' : 'rgba(10,132,255,0.14)'),
      'box-shadow:' + (ghost ? 'none' : '0 0 0 4px rgba(10,132,255,0.22), 0 0 28px rgba(10,132,255,0.55)'),
      'left:' + r.left + 'px', 'top:' + r.top + 'px', 'width:' + r.width + 'px', 'height:' + r.height + 'px',
      'transition:opacity .18s ease',
    ].join(';');
    document.documentElement.appendChild(d);
    return d;
  };
  let count = 0;
  for (const ref of refs) {
    const el = document.querySelector('[data-jv-ref="' + ref + '"]');
    if (!el) continue;
    try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch {}
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    make(r, true);
    make(r, false);
    count++;
  }
  return count;
})`;

const CLEAR_ALL_JS = `(() => {
  document.querySelectorAll('[data-jv-ring]').forEach((n) => n.remove());
  document.querySelectorAll('[data-jv-ref]').forEach((el) => el.removeAttribute('data-jv-ref'));
})()`;

async function clearMarks(page: Page) {
  await withTimeout(page.evaluate(CLEAR_ALL_JS), 1200, undefined).catch(() => {});
}

async function highlightRefs(page: Page, refs: number[]): Promise<number> {
  if (!refs.length) return 0;
  const res = await withTimeout(
    page.evaluate(
      ({ src, list }: { src: string; list: number[] }) => {
        // eslint-disable-next-line no-new-func
        const fn = new Function(`return (${src})`)() as (refs: number[]) => number;
        return fn(list);
      },
      { src: HIGHLIGHT_JS, list: refs }
    ),
    2000,
    0
  );
  return Number(res) || 0;
}

/** Fast, deterministic plan for plain click / fill / type / choose commands.
 *  No model call: instant, and it works when the free model is busy. */
function localPlan(
  instruction: string,
  refs: InteractiveRef[]
): { steps: Array<Record<string, unknown>>; summary: string } | null {
  const text = instruction.trim();
  if (!text || text.length > 140) return null;
  const norm = (s: string) => s.toLowerCase().replace(/["'“”‘’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  const STOP = new Set(["the", "a", "an", "field", "box", "input", "button", "link", "option", "please", "my", "this", "that", "and", "then", "with", "on", "in", "into", "to", "of"]);
  const wordsOf = (s: string) => norm(s).split(" ").filter((w) => w.length > 1 && !STOP.has(w));
  const pick = <T extends { text: string }>(items: T[], query: string): T | null => {
    const q = norm(query);
    const qw = wordsOf(query);
    let best: T | null = null;
    let score = 0;
    for (const it of items) {
      const t = norm(it.text);
      if (!t) continue;
      let s = 0;
      if (t === q) s += 8;
      else if (q && (t.includes(q) || q.includes(t))) s += 4;
      for (const w of qw) {
        if (t.split(" ").includes(w)) s += 3;
        else if (t.includes(w)) s += 2;
      }
      if (s > score) {
        score = s;
        best = it;
      }
    }
    return score >= 3 ? best : null;
  };

  const pressM = /\s+and\s+(?:then\s+)?(?:press|hit)\s+(?:the\s+)?(?:enter|return)\b/i;
  const pressEnter = pressM.test(text);
  const rest = text.replace(pressM, "").trim();
  let value = "";
  let fieldHint = "";
  let m = rest.match(/^(?:fill|put)\s+(?:in\s+)?(?:the\s+)?(.+?)\s+with\s+["'“]?(.+?)["'”]?\s*$/i);
  if (m) {
    fieldHint = m[1];
    value = m[2];
  } else {
    m = rest.match(/^(?:type|enter|write)\s+["'“]?(.+?)["'”]?\s+(?:in|into|on)\s+(?:the\s+)?(.+?)\s*$/i);
    if (m) {
      value = m[1];
      fieldHint = m[2];
    }
  }
  if (value && fieldHint) {
    const fields = refs.filter(
      (r) => r.tag === "textarea" || (r.tag === "input" && !/^(?:checkbox|radio|file|submit|button|range|color|hidden)$/i.test(r.type))
    );
    const target = pick(fields, fieldHint) || (fields.length === 1 ? fields[0] : null);
    if (target) {
      const steps: Array<Record<string, unknown>> = [{ op: "fill", ref: target.ref, label: target.text, value }];
      if (pressEnter) steps.push({ op: "press", ref: target.ref, label: target.text, key: "Enter" });
      return {
        steps,
        summary: `Fill "${target.text}" with "${value}"${pressEnter ? " and press Enter" : ""}`,
      };
    }
  }

  const selM = text.match(/^(?:choose|select|pick)\s+["'“]?(.+?)["'”]?(?:\s+(?:as|for|from|in)\s+.*)?$/i);
  if (selM) {
    const option = selM[1].trim();
    const selects = refs.filter((r) => r.tag === "select");
    const target = pick(selects, option) || (selects.length === 1 ? selects[0] : null);
    if (target && option) {
      return { steps: [{ op: "select", ref: target.ref, label: target.text, value: option }], summary: `Choose "${option}" in "${target.text}"` };
    }
  }

  const clickM = text.match(/^(?:click|tap|press)\s+(?:the\s+)?["'“]?(.+?)["'”]?(?:\s+(?:button|link|tab))?\s*$/i);
  if (clickM) {
    const name = clickM[1].trim();
    const clickables = refs.filter(
      (r) => r.tag === "button" || r.tag === "a" || r.type === "submit" || r.type === "button" || r.type === "reset"
    );
    const target = pick(clickables, name);
    if (target && name) {
      return { steps: [{ op: "click", ref: target.ref, label: target.text }], summary: `Click "${target.text}"` };
    }
  }
  return null;
}

async function planAction(
  instruction: string,
  preferUrl?: string
): Promise<{ ok: boolean; handled?: boolean; error?: string } & Partial<PlanActionResult>> {
  const browser = await liveBrowser();
  if (!browser) return { ok: false, error: "No debuggable browser is open. Start it with launch-jarvis-browser.bat." };
  const pages = await webPages(browser);
  const active = (preferUrl && pages.find((p) => p.url() === preferUrl)) || (await pickActivePage(pages));
  if (!active) return { ok: false, error: "No browser tab is open." };
  const url = active.url();
  const snap = await snapshotPage(active, 3500);
  if (!snap) return { ok: false, error: "Could not read this page." };

  const refs = await withTimeout(
    active.evaluate(() => {
      document.querySelectorAll("[data-jv-ref]").forEach((el) => el.removeAttribute("data-jv-ref"));
      const sel =
        'a[href], button, input:not([type=hidden]), textarea, select, [role="button"], [role="link"], [role="textbox"], [role="combobox"], [contenteditable="true"]';
      const out: Array<{ ref: number; tag: string; type: string; text: string; inView: boolean }> = [];
      let n = 0;
      for (const el of Array.from(document.querySelectorAll(sel))) {
        const r = el.getBoundingClientRect();
        const st = getComputedStyle(el);
        if (r.width < 2 || r.height < 2 || st.visibility === "hidden" || st.display === "none") continue;
        const tag = el.tagName.toLowerCase();
        const text = (
          el.getAttribute("aria-label") ||
          el.getAttribute("placeholder") ||
          el.getAttribute("title") ||
          (el as HTMLElement).innerText ||
          (el as HTMLInputElement).value ||
          el.getAttribute("alt") ||
          ""
        )
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 80);
        if (!text) continue;
        el.setAttribute("data-jv-ref", String(n));
        out.push({
          ref: n,
          tag,
          type: (el.getAttribute("type") || "").toLowerCase(),
          text,
          inView: r.top >= 0 && r.bottom <= innerHeight,
        });
        n++;
        if (n >= 90) break;
      }
      return out;
    }),
    4000,
    [] as InteractiveRef[]
  );

  const compactRefs = refs
    .slice(0, 90)
    .map((r) => `${r.ref}:${r.tag}${r.type ? `[${r.type}]` : ""} "${r.text}"${r.inView ? "" : " (off-screen)"}`)
    .join("\n");

  const system = `You turn one user instruction into browser steps on the ACTIVE tab.
Reply with STRICT JSON only:
{"steps":[{"op":"click|fill|type|press|select|open_link|open_tab|back|scroll","ref":<number if element>,"value":"<text>","key":"<Enter|Escape|Tab|ArrowDown|...>","url":"<https url>"}],"summary":"<one short line>"}
Rules:
- Use at most 3 steps. Use the fewest steps that finish the job.
- "ref" must be a number from the Element list. Never invent refs.
- click / open_link / fill / type / select / press need a ref unless press is a global key.
- "fill" sets an input's value. "type" focus + types characters. "select" picks an option by visible text.
- "open_link" opens the linked element in a new tab. "open_tab" opens a URL (fill url) in a new tab. "back" goes back. "scroll" scrolls (value: up or down).
- If the instruction is not a browser action on this page, reply {"steps":[],"summary":""}.
- Keep summary in plain words: e.g. "Click 'Sign in'", "Type 'shoes' and press Enter".
- Do not use markdown or code fences.`;

  const user = `Page: ${snap.title}\nURL: ${snap.url}\nForm fields: ${snap.formFields}\nSelected text: ${snap.selection.slice(0, 300)}\nFocused field: ${snap.focus ? `${snap.focus.tag} ${snap.focus.label}` : "none"}\n\nElement list (ref:tag "text"):\n${compactRefs || "(no interactive elements)"}\n\nInstruction: ${instruction}`;

  let parsed: { steps?: unknown; summary?: unknown } | null = localPlan(instruction, refs);
  let lastRaw = "";
  if (!parsed) {
    try {
      const raw = await agentLlm({
        system,
        user,
        maxTokens: 320,
        temperature: 0.1,
        timeoutMs: 20_000,
        label: "orb-act",
      });
      lastRaw = raw;
      parsed = parseJsonLoose<{ steps?: unknown; summary?: unknown }>(raw);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  const ops = new Set(["click", "fill", "type", "press", "select", "open_link", "open_tab", "back", "scroll"]);
  const steps: PlanStep[] = [];
  const rawSteps = Array.isArray(parsed?.steps) ? (parsed!.steps as Record<string, unknown>[]) : [];
  for (const s of rawSteps.slice(0, 3)) {
    const op = String(s?.op || "") as PlanStep["op"];
    if (!ops.has(op)) continue;
    const step: PlanStep = { op };
    if (s.ref !== undefined && s.ref !== null) {
      const ref = Number(s.ref);
      if (!Number.isInteger(ref) || !refs.some((r) => r.ref === ref)) continue;
      step.ref = ref;
      step.label = refs.find((r) => r.ref === ref)?.text || "";
    }
    if (typeof s.value === "string") step.value = s.value.slice(0, 400);
    if (typeof s.key === "string") step.key = s.key.slice(0, 24);
    if (typeof s.url === "string" && /^https?:\/\//i.test(s.url)) step.url = s.url;
    if (["click", "fill", "type", "select", "open_link"].includes(op) && step.ref === undefined) continue;
    if (op === "open_tab" && !step.url) continue;
    if (op === "press" && !step.key) continue;
    steps.push(step);
  }
  if (!steps.length) {
    console.warn("[orb-act] no usable steps", {
      refs: refs.length,
      raw: rawForLog(parsed),
    });
    return { ok: true, handled: false };
  }

  // Risk check: instruction wording, element wording, or pressing Enter on a
  // checkout-like form. Filling alone is not risky.
  const labels = steps.map((s) => `${s.label || ""} ${s.value || ""}`).join(" ");
  const riskyStep =
    steps.some((s) => (s.op === "click" || s.op === "open_link" || s.op === "press") && RISKY_TARGET.test(s.label || "")) ||
    RISKY_WORDS.test(instruction) ||
    (steps.some((s) => s.op === "press" && /^enter$/i.test(s.key || "")) && RISKY_TARGET.test(labels));
  const risk: "low" | "high" =
    (riskyStep && steps.some((s) => s.op === "click" || s.op === "press" || s.op === "open_link")) ||
    /\b(delete|remove|pay|buy|order|purchase|send|post|publish|tweet|transfer|withdraw)\b/i.test(instruction)
      ? "high"
      : "low";

  const summary =
    (typeof parsed?.summary === "string" && parsed.summary.trim().slice(0, 120)) ||
    steps
      .map((s) => {
        if (s.op === "click") return `Click "${s.label}"`;
        if (s.op === "fill") return `Fill "${s.label}" with "${s.value || ""}"`;
        if (s.op === "type") return `Type "${s.value || ""}" into "${s.label}"`;
        if (s.op === "select") return `Choose "${s.value || ""}" in "${s.label}"`;
        if (s.op === "press") return `Press ${s.key}`;
        if (s.op === "open_link") return `Open "${s.label}" in a new tab`;
        if (s.op === "open_tab") return `Open ${s.url}`;
        if (s.op === "back") return "Go back";
        if (s.op === "scroll") return `Scroll ${s.value || "down"}`;
        return s.op;
      })
      .join(", then ");

  const refList = steps.filter((s) => s.ref !== undefined).map((s) => s.ref as number);
  const highlighted = await highlightRefs(active, refList);
  const token = `act_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  state.plans.set(token, { pageUrl: snap.url, steps, risk, summary, createdAt: Date.now() });
  // Keep the table small.
  if (state.plans.size > 40) {
    const old = [...state.plans.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt).slice(0, state.plans.size - 30);
    for (const [k] of old) state.plans.delete(k);
  }
  return {
    ok: true,
    handled: true,
    token,
    plan: { summary, steps, risk, riskReason: risk === "high" ? "This action can pay, send, post, delete or log in." : "", highlighted },
    autoRunMs: risk === "high" ? 0 : 1500,
  };
}

function rawForLog(parsed: unknown): string {
  try {
    return JSON.stringify(parsed).slice(0, 300);
  } catch {
    return String(parsed).slice(0, 300);
  }
}

export type PlanActionResult = {
  token: string;
  plan: { summary: string; steps: PlanStep[]; risk: "low" | "high"; riskReason: string; highlighted: number };
  autoRunMs: number;
};

async function runPlan(token: string, approved = false): Promise<{ ok: boolean; handled?: boolean; summary?: string; detail?: string; error?: string; needsConfirm?: boolean }> {
  const plan = state.plans.get(token);
  if (!plan) return { ok: false, error: "This preview expired. Ask again." };
  if (plan.risk === "high" && !approved) {
    return { ok: false, needsConfirm: true, error: "This action needs your confirmation." };
  }
  const browser = await liveBrowser();
  if (!browser) return { ok: false, error: "Browser disconnected." };
  const pages = await webPages(browser);
  const active = await pickActivePage(pages);
  if (!active) return { ok: false, error: "No browser tab is open." };
  if (active.url() !== plan.pageUrl) {
    await clearMarks(active);
    state.plans.delete(token);
    return { ok: false, error: "The page changed, so I stopped. Ask again." };
  }

  const done: string[] = [];
  try {
    for (let i = 0; i < plan.steps.length; i++) {
      const step = plan.steps[i];
      const loc = step.ref !== undefined ? active.locator(`[data-jv-ref="${step.ref}"]`).first() : null;
      if (loc && (await loc.count()) === 0) {
        return { ok: false, error: `Could not find "${step.label || "the element"}" on the page. It may have moved.` };
      }
      if (step.op === "click") {
        await loc!.click({ timeout: 3500 });
        done.push(`Clicked "${step.label}"`);
        await sleep(450);
        await active.waitForLoadState("domcontentloaded", { timeout: 3500 }).catch(() => {});
      } else if (step.op === "open_link") {
        const href = await loc!.evaluate((el) => (el as HTMLAnchorElement).href || el.closest("a")?.getAttribute("href") || "");
        const abs = href && href.startsWith("http") ? href : "";
        if (!abs) return { ok: false, error: "That element has no link to open." };
        const ctx = active.context();
        const fresh = await ctx.newPage();
        await fresh.goto(abs, { waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => {});
        done.push(`Opened "${step.label}" in a new tab`);
      } else if (step.op === "open_tab") {
        const fresh = await active.context().newPage();
        await fresh.goto(step.url!, { waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => {});
        done.push(`Opened ${step.url} in a new tab`);
      } else if (step.op === "back") {
        await active.goBack({ timeout: 8000, waitUntil: "domcontentloaded" }).catch(() => {});
        done.push("Went back");
      } else if (step.op === "scroll") {
        const dy = /up/i.test(step.value || "") ? -600 : 600;
        await active.evaluate((d: number) => window.scrollBy({ top: d, behavior: "smooth" }), dy);
        done.push(`Scrolled ${dy < 0 ? "up" : "down"}`);
        await sleep(250);
      } else if (step.op === "fill") {
        const editable = await loc!.evaluate((el) => (el as HTMLElement).isContentEditable === true);
        if (editable) {
          await loc!.click({ timeout: 3000 });
          await active.keyboard.press("Control+A").catch(() => {});
          await active.keyboard.insertText(step.value || "");
        } else {
          await loc!.fill(step.value || "", { timeout: 3500 });
        }
        done.push(`Filled "${step.label}"`);
      } else if (step.op === "type") {
        await loc!.click({ timeout: 3000 });
        await active.keyboard.type(step.value || "", { delay: 12 });
        done.push(`Typed into "${step.label}"`);
      } else if (step.op === "press") {
        if (loc) await loc.press(step.key || "Enter", { timeout: 3000 });
        else await active.keyboard.press(step.key || "Enter");
        done.push(`Pressed ${step.key}`);
        await sleep(450);
        await active.waitForLoadState("domcontentloaded", { timeout: 3500 }).catch(() => {});
      } else if (step.op === "select") {
        const v = step.value || "";
        await loc!.selectOption({ label: v }, { timeout: 3000 }).catch(async () => {
          await loc!.selectOption(v, { timeout: 3000 });
        });
        done.push(`Chose "${v}" in "${step.label}"`);
      }
    }
    await clearMarks(active);
    state.plans.delete(token);
    return { ok: true, summary: plan.summary, detail: done.join(", then ") };
  } catch (e) {
    await clearMarks(active).catch(() => {});
    return { ok: false, error: `The page did not let me finish: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}` };
  }
}

export async function cancelPlan(token: string): Promise<{ ok: boolean }> {
  const plan = state.plans.get(token);
  if (plan) state.plans.delete(token);
  const browser = await liveBrowser();
  if (browser) {
    const pages = await webPages(browser);
    const active = await pickActivePage(pages);
    if (active) await clearMarks(active);
  }
  return { ok: true };
}

/** Quick, unambiguous commands run at once without an LLM round-trip. */
async function quickCommand(instruction: string): Promise<{ handled: boolean; summary?: string; error?: string } | null> {
  const text = instruction.trim().toLowerCase();
  const browser = await liveBrowser();
  if (!browser) return null;
  const pages = await webPages(browser);
  const active = await pickActivePage(pages);
  if (!active && !/^(?:go |navigate )?back\b/.test(text)) return null;

  // ── Tab janitor: natural-language tab care (group, tidy, listen, find) ──
  const rawInstr = instruction.trim();
  const tabTitles = async (p: Page) => {
    const t = await withTimeout(p.title(), 800, "");
    return t || p.url();
  };

  // Which tab is playing sound?
  if (/\b(?:which|what)\s+tab\b[^?]*\b(?:playing|sound|audio|music|noise|noisy)\b|\bwhat(?:'s| is) (?:making|playing) (?:that )?(?:noise|sound|music)\b|\bwhich tab (?:is|has) (?:the )?(?:sound|audio)\b/i.test(rawInstr)) {
    const playing: string[] = [];
    for (const p of pages) {
      const on = await withTimeout(
        p.evaluate(() => {
          try {
            const ms = (navigator as unknown as { mediaSession?: { playbackState?: string } }).mediaSession;
            if (ms && ms.playbackState === "playing") return true;
            const els = Array.from(document.querySelectorAll("video, audio")) as HTMLMediaElement[];
            if (els.some((e) => !e.paused && !e.ended && e.readyState >= 2)) return true;
          } catch {
            /* page blocked */
          }
          return false;
        }),
        1200,
        false
      );
      if (on) playing.push(await tabTitles(p));
    }
    if (!playing.length) return { handled: true, summary: "No open tab is playing sound right now." };
    return { handled: true, summary: `Tab playing sound: ${playing.slice(0, 3).join(", ")}` };
  }

  // Find the tab I was reading N minutes / hours ago
  const asksHistory =
    /\b(?:find|show|open|take\s+me\s+(?:back\s+)?to|reopen|get\s+back\s+to)\b[^.?!]*\b(?:tab|page|site|article|video|thing)\b[^.?!]*\b(?:ago|yesterday|last\s+(?:night|morning|evening)|this\s+(?:morning|afternoon|evening))\b/i.test(rawInstr) ||
    /\bwhat\s+(?:was|were)\s+i\s+(?:reading|looking\s+at|viewing|on)\b[^.?!]*\b(?:ago|yesterday|last\s+(?:night|morning|evening)|this\s+(?:morning|afternoon|evening))\b/i.test(rawInstr) ||
    /\b(?:what|which)\s+(?:tab|page)\s+(?:was|were)\s+i\s+(?:reading|looking\s+at|viewing)\b/i.test(rawInstr);
  if (asksHistory) {
    const when = parseReadingTime(rawInstr) ?? Date.now() - 2 * 3_600_000;
    const log = loadTabLog();
    if (!log.length) return { handled: true, error: "I don't have any tab history yet. Open a few tabs and ask again." };
    let best = log[0];
    for (const e of log) if (Math.abs(e.ts - when) < Math.abs(best.ts - when)) best = e;
    const openPage = pages.find((p) => p.url() === best.url);
    if (openPage) {
      await openPage.bringToFront().catch(() => {});
      return { handled: true, summary: `Found the page from my history: "${best.title}" — switched to that tab.` };
    }
    try {
      const fresh = await active!.context().newPage();
      await fresh.goto(best.url, { waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => {});
      return { handled: true, summary: `Found the page from my history: "${best.title}" — opened it in a new tab.` };
    } catch (e) {
      return { handled: true, error: e instanceof Error ? e.message : String(e) };
    }
  }

  // Close duplicate tabs
  if (/^(?:please\s+|can you\s+|could you\s+)?(?:close|remove|kill)\s+(?:all\s+)?(?:the\s+|my\s+)?duplicate(?:d)?\s+tabs?\b|^(?:close|remove|kill)\s+(?:all\s+)?(?:the\s+|my\s+)?tabs?\s+(?:that\s+are\s+)?duplicat(?:e|ed)\b/i.test(rawInstr)) {
    const seen = new Set<string>();
    const closed: string[] = [];
    for (const p of pages) {
      const u = p.url();
      if (seen.has(u)) {
        closed.push(await tabTitles(p));
        await p.close().catch(() => {});
      } else seen.add(u);
    }
    return closed.length
      ? { handled: true, summary: `Closed ${closed.length} duplicate tab${closed.length === 1 ? "" : "s"}: ${closed.slice(0, 5).join(", ")}` }
      : { handled: true, summary: "No duplicate tabs are open." };
  }

  // Close tabs about <topic> / close <topic> tabs
  const closeAbout =
    rawInstr.match(/^(?:please\s+|can you\s+|could you\s+)?(?:close|remove|kill)(?:\s+all)?(?:\s+the|\s+my)?\s+tabs?\s+(?:about|with|on|for|mentioning|related\s+to|named|called|that\s+mention|that\s+contain(?:ing)?)\s+(.+?)\s*$/i) ||
    rawInstr.match(/^(?:please\s+|can you\s+|could you\s+)?(?:close|remove|kill)(?:\s+all)?(?:\s+the|\s+my)?\s+(.+?)\s+tabs?\s*$/i);
  if (closeAbout) {
    const topic = closeAbout[1].replace(/^["'“”‘’]|["'“”‘’]$/g, "").replace(/[.!?]+$/, "").trim();
    const want = topic.toLowerCase();
    const words = want.split(/\s+/).filter((w) => w.length > 1);
    const matched: Page[] = [];
    for (const p of pages) {
      const hay = ((await tabTitles(p)) + " " + p.url()).toLowerCase();
      if (!want || hay.includes(want) || (words.length > 1 && words.every((w) => hay.includes(w)))) matched.push(p);
    }
    if (!matched.length) return { handled: true, summary: `No open tab matches "${topic}".` };
    const titles: string[] = [];
    for (const p of matched) {
      titles.push(await tabTitles(p));
      await p.close().catch(() => {});
    }
    return { handled: true, summary: `Closed ${titles.length} tab${titles.length === 1 ? "" : "s"} about "${topic}": ${titles.slice(0, 4).join(", ")}` };
  }

  // Group my tabs (by site)
  if (/^(?:please\s+|can you\s+|could you\s+)?(?:group|organi[sz]e|sort|tidy)(?:\s+up)?\s+(?:all\s+)?(?:my\s+|the\s+|these\s+|open\s+)*(?:\d+\s+)?tabs?\b/i.test(rawInstr) ||
      /^(?:please\s+)?(?:show|list)\s+(?:my\s+)?tabs?\s+grouped\b/i.test(rawInstr)) {
    const groups = new Map<string, Array<{ title: string; url: string; active: boolean }>>();
    for (const p of pages) {
      let host = "other";
      try {
        host = new URL(p.url()).hostname.replace(/^www\./, "");
        if (host === "127.0.0.1" || host === "localhost") host = "local pages";
      } catch {
        /* ignore */
      }
      const list = groups.get(host) || [];
      list.push({ title: await tabTitles(p), url: p.url(), active: p === active });
      groups.set(host, list);
    }
    const ordered = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
    const summary = ordered.map(([host, list]) => `${host} ×${list.length} (${list.slice(0, 2).map((x) => x.title.slice(0, 28)).join("; ")}${list.length > 2 ? "; …" : ""})`).join(" · ");
    return { handled: true, summary: `${pages.length} open tabs in ${ordered.length} group${ordered.length === 1 ? "" : "s"}: ${summary}` };
  }

  // Open a URL in a new tab.
  const openNew = instruction.trim().match(/^open\s+(https?:\/\/\S+|(?:[\w-]+\.)+[a-z]{2,}(?:\/\S*)?)\s+in\s+(?:a\s+)?new\s+tab\b/i);
  if (openNew) {
    const raw = openNew[1];
    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    try {
      const fresh = await active!.context().newPage();
      await fresh.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => {});
      return { handled: true, summary: `Opened ${raw} in a new tab` };
    } catch (e) {
      return { handled: true, error: e instanceof Error ? e.message : String(e) };
    }
  }
  // Switch to tab N.
  const sw = text.match(/^(?:switch|go|jump)\s+to\s+(?:the\s+)?(?:tab\s+)?(\d+|first|second|third|fourth|fifth|last)(?:\s+tab)?$/);
  if (sw && pages.length) {
    const map: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };
    const n = map[sw[1]] ?? (sw[1] === "last" ? pages.length : Number(sw[1]));
    if (n >= 1 && n <= pages.length) {
      const target = pages[n - 1];
      await target.bringToFront().catch(() => {});
      let title = target.url();
      const t = await withTimeout(target.title(), 800, "");
      if (t) title = t;
      return { handled: true, summary: `Switched to tab ${n}: ${title}` };
    }
    return { handled: true, error: `There are only ${pages.length} tabs open.` };
  }
  if (/^(?:go\s+|navigate\s+)?back(?:\s+one\s+page)?$/.test(text) && active) {
    const ok = await active.goBack({ timeout: 8000, waitUntil: "domcontentloaded" }).catch(() => null);
    return ok ? { handled: true, summary: "Went back one page" } : { handled: true, error: "There is no previous page." };
  }
  const scroll = text.match(/^scroll\s+(up|down)(?:\s+(\d+))?/);
  if (scroll && active) {
    const amount = Math.min(2000, Number(scroll[2] || 600));
    const dy = scroll[1] === "up" ? -amount : amount;
    await active.evaluate((d: number) => window.scrollBy({ top: d, behavior: "smooth" }), dy);
    return { handled: true, summary: `Scrolled ${scroll[1]} ${amount}px` };
  }
  return null;
}

export async function browserAct(
  instruction: string,
  opts: { stage: "plan" | "run" | "cancel"; token?: string; approved?: boolean; tabUrl?: string }
): Promise<Record<string, unknown>> {
  const text = String(instruction || "").trim();
  if (opts.stage === "cancel") {
    if (opts.token) await cancelPlan(opts.token);
    return { ok: true, cancelled: true };
  }
  if (opts.stage === "run") {
    if (!opts.token) return { ok: false, error: "Missing preview token." };
    return (await runPlan(opts.token, !!opts.approved)) as unknown as Record<string, unknown>;
  }
  if (!text) return { ok: false, error: "What should I do on this page?" };
  const quick = await quickCommand(text);
  if (quick) return { ok: !quick.error, handled: true, quick: true, summary: quick.summary, error: quick.error, done: true };
  const planned = (await planAction(text, opts.tabUrl)) as Record<string, unknown>;
  return planned;
}

/** True when the instruction clearly targets the browser page. */
export function looksLikeBrowserAction(text: string): boolean {
  return /\b(click|tap|press|type|fill|select|choose|go back|scroll|open .+ in (?:a )?new tab|switch to tab|this page|this link|this button|search box|search bar|that button)\b/i.test(
    text
  );
}

/** True when the question is about the open page. */
export function looksLikePageQuestion(text: string): boolean {
  return /\b(this|current|open) (page|tab|site|article|video|website|link)|summar(i[sz]e|y) (this|the|it)|explain (this|the page|it) (simply|in simple)|key (points|takeaways)|what does (this|it|the page) say|tl;?dr|on (this|the) page|this video|this article|is this a good deal|check (the|this) total|what does this form need\b/i.test(
    text
  );
}

export function looksLikeCrossTabQuestion(text: string): boolean {
  return /\b(all|open|across|every|these|my|both|other) tabs?\b|\bwhich tab\b|\bcompare (my |the |all )?(open )?(tabs|pages)\b/i.test(text);
}
