// Movie ticket booking on BookMyShow — one shared path for the command bar,
// the orb chat and the autonomous task agent.
//
// What made this stall before:
//   * BookMyShow now opens a "Select your region" bottom sheet on every city
//     page. Clicks behind it do nothing, so the old selector loop waited
//     forever on a page that looked loaded.
//   * The old lane navigated to /explore/movies-<city> but ignored the sheet.
//   * "near me" was parsed as a city name and defaulted to Mumbai.
//
// This service drives the same hardened browser engine the agent uses (no bot
// wall), closes the region sheet by clicking its own city row, searches the
// overlay, and opens the movie's real page. It never touches seats or payment:
// the window is left open so the user can pick a show themselves.

import { createAgentSession, type AgentSession } from "@/lib/browser/engine";

const BASE =
  process.env.INTERNAL_BASE_URL || process.env.INTERNAL_API_URL || "http://localhost:3000";

export interface MovieAsk {
  movie: string;
  city?: string;
  /** The user said "near me", "nearby", "my location" … */
  nearMe: boolean;
}

export interface MovieBookingResult {
  ok: boolean;
  status: "showtimes" | "upcoming" | "not-listed" | "blocked" | "error";
  movieTitle?: string;
  city?: string;
  url: string;
  message: string;
}

const NON_MOVIE_TICKETS = /\b(flight|flights|train|trains|bus|buses|hotel|hotels|concert|event|events|match|matches|ipl|cricket)\b/i;
/** "book a cab", "book a table", "book an appointment" are not cinema. */
const NON_CINEMA_BOOKING = /\b(cab|taxi|uber|ola|table|appointment|haircut|salon|plumber|electrician|doctor|dentist|room|stay|ticket counter for bus|visa|passport)\b/i;

/** Strip the booking phrasing so only the title is left. */
function cleanTitle(raw: string): string {
  let t = raw
    .replace(/["“”']/g, " ")
    .replace(/\b(?:please|boss|jarvis|for me|me)\b/gi, " ")
    .replace(/\b(?:tonight|today|tomorrow|this weekend|this evening|morning|afternoon|evening)\b/gi, " ")
    .replace(/\b(?:at|around|by)\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b/gi, " ")
    .replace(/\b(?:for|with)\s+\d{1,2}\s*(?:people|persons?|tickets?|seats?|adults?)\b/gi, " ")
    .replace(/\b(?:imax|4dx|3d|2d|pvr|inox|cinepolis)\b/gi, " ")
    .replace(/\b(?:tickets?|seats?|shows?|showtimes?|movie|movies|film)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Trim a trailing location clause that survived, even after its noun was
  // already stripped ("doomsday near" → "doomsday").
  t = t
    .replace(/\s+(?:in|at|near|around)\s+[a-z0-9 .'-]+$/i, "")
    .replace(/\s+(?:near|nearby|around|close to)$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return t;
}

/**
 * Understand any reasonable phrasing for "book a movie ticket":
 *   "book doomsday", "get a ticket for doomsday near me",
 *   "avengers doomsday tickets in bengaluru", "i want to watch doomsday tomorrow"
 * Returns null when the message is not a cinema request.
 */
export function parseMovieGoal(text: string): MovieAsk | null {
  const raw = String(text || "").trim();
  if (!raw || raw.length > 220) return null;
  const lower = raw.toLowerCase();
  if (NON_MOVIE_TICKETS.test(lower) || NON_CINEMA_BOOKING.test(lower)) return null;

  const strong = /\b(movie|movies|film|cinema|multiplex|bookmyshow|showtimes?|tickets?|seats?)\b/.test(lower);
  const verb = /\b(book|buy|get|grab|reserve|want|need|watch|see|find)\b/.test(lower);
  if (!strong && !verb) return null;
  // A bare "watch/see something" could be anything — require a cinema hint.
  const timeOrPlace = /\b(near me|nearby|near my|around me|my location|my loc|tomorrow|today|tonight|this weekend|show|hall|theatre|theater)\b/.test(lower);
  if (!strong && /\b(want|need)\s+to\s+(watch|see)\b|^\s*(watch|see)\b/.test(lower) && !timeOrPlace) return null;

  // City: "in bengaluru"; "near me" means the live coordinates instead.
  const nearMe = /\b(near me|nearby|near my|around me|close to me|my location|my loc)\b/.test(lower);
  let city: string | undefined;
  let work = raw;
  const cityMatch = work.match(/\b(?:in|at)\s+([A-Za-z][A-Za-z .'-]{1,30}?)(?=\s*(?:,|\.|$|\s+(?:near|for|on|tomorrow|today|tonight|this|under)\b))/i);
  if (cityMatch) {
    // "bengaluru" reads badly in a reply; city names are proper nouns.
    city = cityMatch[1].trim().replace(/\b\w/g, (c) => c.toUpperCase());
    work = work.replace(cityMatch[0], " ");
  }
  // Drop the parts that describe when/where/budget, leaving the title.
  work = work
    .replace(/\b(near me|nearby|near my location|around me|close to me|my location|my loc)\b/gi, " ")
    .replace(/\b(tonight|today|tomorrow|this weekend|this evening|morning|afternoon|evening)\b/gi, " ")
    .replace(/\b(?:under|below|within)\s*₹?\s*\d+/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Title: after "ticket(s) for/to", then "<title> tickets", then a booking
  // verb, then "movie called/named", then a watch/see request.
  let movie = "";
  const patterns = [
    /\b(?:tickets?|seats?)\s+(?:for|to)\s+(.+)$/i,
    /\b(?:book|buy|grab|reserve|get)\s+(?:me\s+)?(?:an?\s+)?(?:movie\s+)?(?:tickets?|seats?)\s*(?:for)?\s+(.+)$/i,
    /\b(?:book|buy|grab|reserve)\s+(?:me\s+)?(?:an?\s+)?(?:movie|film)?\s*(?:called|named)?\s*(.+)$/i,
    /\bshowtimes?\s+(?:for|of)\s+(.+)$/i,
    /\b(?:movie|film)\s+(?:called|named)\s+(.+)$/i,
    /\b(?:want|need)\s+to\s+(?:watch|see)\s+(?:the\s+)?(?:movie\s+)?(.+)$/i,
    /\b(?:watch|see)\s+(?:me\s+)?(?:the\s+)?(?:movie\s+)?(.+)$/i,
    /^(.+?)\s+(?:movie|film)\s+(?:tickets?|show|booking)s?$/i,
    /^(.+?)\s+(?:tickets?|seats?|showtimes?)$/i,
  ];
  for (const re of patterns) {
    const m = work.match(re);
    if (!m) continue;
    const candidate = cleanTitle(m[1]);
    if (candidate && candidate.length >= 2) {
      movie = candidate;
      break;
    }
  }
  if (!movie) return null;
  // "book a movie" with no title is not enough to act on.
  if (/^(?:a|an|the|some|any|my)?\s*(?:movie|movies|film|films|tickets?|seat|seats)$/i.test(movie)) return null;

  return { movie, city: city && !/^me$/i.test(city) ? city : undefined, nearMe };
}

/** Turn the user's coordinates into candidate city names via the Maps MCP. */
async function cityCandidatesFromCoords(lat: number, lng: number): Promise<string[]> {
  try {
    const res = await fetch(`${BASE}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mcp: "googlemaps", action: "reverse_geocode", params: { lat, lng } }),
    });
    const j = await res.json();
    const namedCity: string = j?.data?.city || "";
    const address: string = j?.data?.address || j?.data?.short || "";
    const parts = address
      .split(",")
      .map((p) => p.trim())
      .filter(
        (p) =>
          p &&
          !/^\d{4,6}$/.test(p) &&
          !/india|karnataka|maharashtra|delhi|tamil nadu|telangana|kerala|gujarat|rajasthan|punjab|haryana|uttar pradesh|west bengal/i.test(p)
      );
    // Nominatim's own city field beats guessing from the display name.
    return [namedCity, ...parts].filter(Boolean).slice(0, 4);
  } catch {
    return [];
  }
}

/** BookMyShow keeps the chosen region (and its geo) in this cookie. */
async function patchRegionGeo(session: AgentSession, lat: number, lng: number) {
  try {
    const cookies = await session.page.context().cookies("https://in.bookmyshow.com");
    const rgn = cookies.find((c) => c.name === "rgn");
    if (!rgn) return;
    const data = JSON.parse(decodeURIComponent(rgn.value));
    data.Lat = String(lat);
    data.Long = String(lng);
    await session.page.context().addCookies([
      {
        name: "rgn",
        value: encodeURIComponent(JSON.stringify(data)),
        domain: rgn.domain,
        path: rgn.path || "/",
        expires: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30,
      },
    ]);
  } catch {
    // The cookie is an optimisation; the sheet still sets the region.
  }
}

/** Pick the region/city in BookMyShow's bottom sheet and wait for it to close. */
async function chooseRegion(session: AgentSession, candidates: string[]): Promise<string | undefined> {
  const page = session.page;
  const sheet = page.locator("#bottomSheet-model-close");
  const open = await sheet.isVisible({ timeout: 3500 }).catch(() => false);
  if (!open) return candidates[0];

  const tried = new Set<string>();
  for (const city of candidates) {
    const key = city.toLowerCase();
    if (!key || tried.has(key)) continue;
    tried.add(key);
    try {
      const cityBox = sheet.locator('input[placeholder="Search for your city"]').first();
      if (await cityBox.isVisible({ timeout: 1200 }).catch(() => false)) {
        await cityBox.fill(city);
        await page.waitForTimeout(1200);
      }
      // Substring match, as the row's text can include its image alt text.
      const row = sheet.locator("li", { hasText: city }).first();
      if (await row.count()) {
        const label = (await row.innerText({ timeout: 1500 }).catch(() => city)).split("\n")[0].trim() || city;
        // force: the sheet overlaps its own rows; hit-testing refuses otherwise.
        await row.click({ force: true, timeout: 5000 });
        await page.waitForTimeout(2200);
        if (!(await sheet.isVisible({ timeout: 800 }).catch(() => false))) return label;
      }
    } catch {
      // try the next candidate
    }
  }
  // Last resort: a popular-city row, so the sheet never blocks the page.
  try {
    const anyRow = sheet.locator("li").first();
    if (await anyRow.count()) {
      const name = (await anyRow.innerText({ timeout: 1500 }).catch(() => "")).trim();
      await anyRow.click({ force: true, timeout: 4000 });
      await page.waitForTimeout(1800);
      return name || candidates[0];
    }
  } catch {}
  return undefined;
}

/** Cookie/consent layers are the other thing that silently eats clicks. */
async function dismissConsent(session: AgentSession) {
  const page = session.page;
  for (const label of [/^accept all$/i, /^accept$/i, /^allow all$/i, /^got it$/i, /^i agree$/i]) {
    const btn = page.getByText(label).first();
    if (await btn.isVisible({ timeout: 700 }).catch(() => false)) {
      await btn.click({ timeout: 2500 }).catch(() => {});
      await page.waitForTimeout(500);
      return;
    }
  }
}

/** BMS shows its own "refresh the page" error card on some loads. */
async function dismissErrorCard(session: AgentSession) {
  const page = session.page;
  const refresh = page.getByText("Refresh", { exact: true }).first();
  if (await refresh.isVisible({ timeout: 1000 }).catch(() => false)) {
    await refresh.click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(2500);
  }
}

/**
 * Search the overlay and return the movie page's URL, taken from the site's
 * own result link (never guessed).
 */
type MovieLink = { href: string; text: string };

/** Poll a check until it returns something truthy or the budget runs out. */
async function waitFor<T>(check: () => Promise<T>, timeoutMs: number, stepMs = 700): Promise<T | null> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await check().catch(() => null as T | null);
    if (v) return v;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return null;
}

/** Diagnostics for the last search attempt, surfaced in the failure reply. */
let lastSearchDiag = "";

/** Any modal left over would swallow every click — close it before acting. */
async function ensureSheetClosed(session: AgentSession) {
  const page = session.page;
  const sheet = page.locator("#bottomSheet-model-close");
  for (let i = 0; i < 2; i++) {
    if (!(await sheet.isVisible({ timeout: 700 }).catch(() => false))) return;
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(500);
    if (!(await sheet.isVisible({ timeout: 500 }).catch(() => false))) return;
    const row = sheet.locator("li").first();
    if (await row.count()) await row.click({ force: true, timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(900);
  }
}

async function findMovieUrls(session: AgentSession, movie: string, citySlug?: string): Promise<string[]> {
  const page = session.page;
  const query = movie.trim();
  lastSearchDiag = "";

  const collectLinks = () =>
    page.evaluate(() => {
      const out: Array<{ href: string; text: string }> = [];
      for (const a of Array.from(document.querySelectorAll('a[href*="/movies/"]'))) {
        const href = (a as HTMLAnchorElement).href;
        const text = ((a as HTMLElement).innerText || "").replace(/\s+/g, " ").trim();
        if (href && text) out.push({ href, text });
      }
      return out;
    });

  // Deterministic path: BookMyShow's own search URL renders the results with
  // real anchors, so no overlay/modal clicking is involved.
  if (citySlug) {
    const searchUrl = `https://in.bookmyshow.com/explore/movies-${citySlug}?search=${encodeURIComponent(query)}`;
    await session.goto(searchUrl);
    await page.waitForTimeout(2500);
    const direct = (await waitFor(collectLinks, 6000)) ?? [];
    if (direct.length) {
      const picks = rankCandidates(direct, query);
      if (picks.length) {
        lastSearchDiag = `direct-url, links=${direct.length}`;
        return picks;
      }
    }
    console.log("[movie] direct search URL gave nothing usable — trying the overlay");
  }

  const trigger = page.locator('span:has-text("Search for Movies")').first();
  let overlay = false;
  for (let i = 0; i < 4; i++) {
    if (await trigger.isVisible({ timeout: 1500 }).catch(() => false)) {
      await trigger.click({ timeout: 4000 }).catch(() => {});
      overlay = true;
      console.log("[movie] search overlay opened");
      break;
    }
    await page.waitForTimeout(700);
  }
  // `:visible` matters: the region sheet leaves hidden inputs in the DOM, and
  // the first matching node is not necessarily the search field.
  const input = page.locator('input[type="text"]:visible, input:not([type]):visible').first();
  const ready = await waitFor(async () => (await input.isVisible().catch(() => false)) || null, 7000);
  if (!ready) {
    const t = await page.title().catch(() => "?");
    const snippet = await page.evaluate(() => (document.body?.innerText || "").slice(0, 90).replace(/\s+/g, " ")).catch(() => "");
    lastSearchDiag = `overlay=${overlay}, searchInput=no, sheet=${await session.page.locator("#bottomSheet-model-close").isVisible({ timeout: 400 }).catch(() => false)}, title=${t}, page="${snippet}"`;
    console.log("[movie] search input never appeared", lastSearchDiag);
    return [];
  }

  const collect = collectLinks;

  const typeQuery = async () => {
    await input.click({ timeout: 3000 }).catch(() => {});
    await input.fill("");
    await page.waitForTimeout(300);
    await input.type(query, { delay: 55 });
  };

  // Only collect AFTER typing: a fresh page has its own movie carousels,
  // which would otherwise be mistaken for search results.
  let links: MovieLink[] = [];
  for (let attempt = 0; attempt < 2 && !links.length; attempt++) {
    await typeQuery();
    links = (await waitFor(collect, 5000)) ?? [];
    if (links.length) break;
    // The overlay previews two results; the results page holds the real links.
    const viewAll = page.getByText("View All Results", { exact: false }).first();
    if (await viewAll.isVisible({ timeout: 1500 }).catch(() => false)) {
      await viewAll.click({ timeout: 4000 }).catch(() => {});
      await page.waitForTimeout(2500);
      links = (await waitFor(collect, 5000)) ?? [];
    }
  }
  const t2 = await page.title().catch(() => "?");
  lastSearchDiag = `overlay=${overlay}, searchInput=yes, links=${links.length}, title=${t2}`;
  console.log(`[movie] ${links.length} result link(s) for "${query}"`);
  if (!links.length) return [];

  return rankCandidates(links, query);
}

interface ShowPick {
  url: string;
  venue: string;
  /** The user locality that matched this venue, when there was one. */
  matched?: string;
  time: string;
  categories: Array<{ name: string; price: number; status: string }>;
  suggestion?: string;
}

/** Today's date in IST, the timezone BookMyShow schedules in. */
function istDate(): string {
  return new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "");
}

/**
 * From the movie page, open a real show and read the seat categories.
 *
 * BookMyShow exposes no distance on the web showtimes page, so "near me" is
 * approximated by matching the user's own locality against venue names; when
 * nothing matches, the earliest available show is used and the venue is named
 * so the user can judge it.
 */
async function openShow(
  session: AgentSession,
  movieUrl: string,
  citySlug: string,
  localities: string[]
): Promise<ShowPick | null> {
  const page = session.page;
  await session.goto(movieUrl);
  await page.waitForTimeout(2500);

  // Click the real control first; if it is intercepted, build the showtimes URL
  // the site itself would have taken us to.
  const book = page.getByText(/book tickets?/i).first();
  const before = session.url();
  if (await book.isVisible({ timeout: 2500 }).catch(() => false)) {
    await book.click({ timeout: 4000, force: true }).catch(() => {});
    await page.waitForTimeout(3000);
  }
  let showUrl = session.url();
  const isShowtimes = /buytickets|seat-layout/i.test(showUrl);

  if (!isShowtimes) {
    const m = movieUrl.match(/\/movies\/([^/]+)\/([^/]+)\/(ET\d+)/);
    if (!m) return null;
    const [, , movieSlug, code] = m;
    const cookies = await page.context().cookies("https://in.bookmyshow.com").catch(() => []);
    const rgn = cookies.find((c) => c.name === "rgn");
    let regionSlug = "";
    try {
      regionSlug = JSON.parse(decodeURIComponent(rgn?.value || "{}")).regionCodeSlug || "";
    } catch {}
    if (!regionSlug) return null;
    showUrl = `https://in.bookmyshow.com/movies/${regionSlug}/${movieSlug}-${citySlug}/buytickets/${code}/${istDate()}`;
    await session.goto(showUrl);
    await page.waitForTimeout(3500);
  }

  const shows = await page.evaluate(() => {
    const out: Array<{ venue: string; time: string }> = [];
    const timeRe = /^\d{1,2}:\d{2}\s*(AM|PM)$/i;
    for (const el of Array.from(document.querySelectorAll("a, button, div, span"))) {
      const t = ((el as HTMLElement).innerText || "").trim();
      if (!timeRe.test(t)) continue;
      let p: HTMLElement | null = el as HTMLElement;
      let venue = "";
      for (let i = 0; i < 7 && p; i++) {
        p = p.parentElement;
        const txt = p?.innerText || "";
        const m = txt.match(/^([^\n:]{3,60}):\s*[^\n]{2,40}/);
        if (m) {
          venue = m[1].trim();
          break;
        }
      }
      out.push({ venue, time: t });
    }
    return out.slice(0, 120);
  });
  if (!shows.length) return null;

  const matchOf = (v: string) => localities.find((l) => l.length > 3 && v.toLowerCase().includes(l.toLowerCase()));
  const matchedShow = shows.find((s) => matchOf(s.venue));
  const chosen = matchedShow || shows.find((s) => s.venue) || shows[0];
  const matched = matchedShow ? matchOf(matchedShow.venue) : undefined;

  const clicked = await page
    .evaluate(({ venue, time }) => {
      const timeRe = /^\d{1,2}:\d{2}\s*(AM|PM)$/i;
      for (const el of Array.from(document.querySelectorAll("a, button, div, span"))) {
        if (!timeRe.test(((el as HTMLElement).innerText || "").trim())) continue;
        let p: HTMLElement | null = el as HTMLElement;
        let v = "";
        for (let i = 0; i < 7 && p; i++) {
          p = p.parentElement;
          const m = (p?.innerText || "").match(/^([^\n:]{3,60}):\s*[^\n]{2,40}/);
          if (m) {
            v = m[1].trim();
            break;
          }
        }
        if (v === venue && ((el as HTMLElement).innerText || "").trim() === time) {
          (el as HTMLElement).click();
          return true;
        }
      }
      return false;
    }, chosen)
    .catch(() => false);
  if (!clicked) return null;
  await page.waitForTimeout(5000);

  const seatPage = session.url();
  const categories = await page.evaluate(() => {
    const text = document.body?.innerText || "";
    const out: Array<{ name: string; price: number; status: string }> = [];
    const re = /([A-Z][A-Z0-9 ]{2,20})\s*\n?\s*₹\s*(\d[\d,]*)\s*\n?\s*(AVAILABLE|FILLING FAST|SOLD OUT|BESTSELLER)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      out.push({ name: m[1].trim(), price: Number(m[2].replace(/,/g, "")), status: m[3] });
    }
    return out.slice(0, 8);
  });

  const available = categories.filter((c) => /AVAILABLE|FILLING FAST|BESTSELLER/.test(c.status));
  // Balanced pick: the median-priced available category, cheapest as tiebreak.
  const sorted = [...available].sort((a, b) => a.price - b.price);
  const suggestion = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : undefined;

  return {
    url: seatPage,
    venue: chosen.venue || "cinema",
    matched,
    time: chosen.time,
    categories,
    suggestion: suggestion ? `${suggestion.name} (₹${suggestion.price})` : undefined,
  };
}

/**
 * Rank every result for the requested title, deduped by movie code. The caller
 * walks the list because one title can have several listings (original,
 * re-release, upcoming) and only one of them may have shows today.
 */
function rankCandidates(links: Array<{ href: string; text: string }>, query: string): string[] {
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const score = (text: string) => {
    const t = text.toLowerCase();
    const hits = words.filter((w) => t.includes(w)).length;
    return hits * 10 - Math.min(text.length / 20, 6);
  };
  const seen = new Set<string>();
  return [...links]
    .filter((l) => score(l.text) > 0)
    .sort((a, b) => score(b.text) - score(a.text))
    .map((l) => l.href)
    .filter((href) => {
      const code = href.match(/ET\d+/)?.[0] ?? href;
      if (seen.has(code)) return false;
      seen.add(code);
      return true;
    })
    .slice(0, 4);
}

export async function bookMovieTickets(opts: {
  movie: string;
  city?: string;
  lat?: number;
  lng?: number;
  /** Show the browsing window (default true). */
  headed?: boolean;
  /** Keep the window open this long so the user can pick a show. */
  keepOpenMs?: number;
}): Promise<MovieBookingResult> {
  const movie = opts.movie.trim();
  const headed = opts.headed !== false;
  let session: AgentSession | null = null;
  let city: string | undefined = opts.city?.trim() || undefined;
  let url = "https://in.bookmyshow.com";

  try {
    const geoCity =
      !city && opts.lat != null && opts.lng != null ? await cityCandidatesFromCoords(opts.lat, opts.lng) : [];
    const candidates = [city, ...geoCity, process.env.JARVIS_PROFILE_CITY].filter(Boolean) as string[];
    if (!city && candidates.length) city = candidates[0];

    const slug = (candidates[0] || city || "mumbai").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    // Real Chrome first: BookMyShow's Cloudflare blocks the bundled binary
    // outright ("Sorry, you have been blocked"), and the user's own browser
    // also carries their logins. The bundled isolated browser is the fallback
    // for when Chrome is not running.
    session = await createAgentSession({ realBrowser: true, headed: true }).catch(async (e) => {
      console.warn("[movie] real browser unavailable, falling back to bundled:", e?.message || e);
      return createAgentSession({ headed, isolated: true });
    });
    // let: freshen() swaps the page, so every later read must go through it.
    let page = session.page;

    const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    // A city page has the stable search overlay; the generic page renders a
    // different header after the region reload.
    const startCity = candidates[0] || city;
    url = startCity
      ? `https://in.bookmyshow.com/explore/movies-${slugOf(startCity)}`
      : "https://in.bookmyshow.com/explore/movies";
    await session.goto(url);
    await page.waitForTimeout(2200);

    const chosen = await chooseRegion(session, candidates.length ? candidates : [slug.replace(/-/g, " ")]);
    if (chosen) city = chosen;
    if (opts.lat != null && opts.lng != null) await patchRegionGeo(session, opts.lat, opts.lng);
    // Re-enter the city page with the region cookie set: the sheet is gone and
    // the search overlay is the one we know how to drive.
    if (city) {
      await session.goto(`https://in.bookmyshow.com/explore/movies-${slugOf(city)}`);
      await page.waitForTimeout(1200);
    }
    await dismissErrorCard(session);

    const blocked = async () => {
      const title = await session!.page.title().catch(() => "");
      if (/attention required|just a moment|access denied/i.test(title)) return true;
      const body = await session!.page.evaluate(() => (document.body?.innerText || "").slice(0, 300)).catch(() => "");
      return /you have been blocked|enable javascript and cookies|verify you are human/i.test(body);
    };
    if (await blocked()) {
      return {
        ok: false,
        status: "blocked",
        city,
        url: session.url(),
        message:
          `BookMyShow is blocking the automation browser with Cloudflare (\u201cSorry, you have been blocked\u201d), so I stopped instead of pretending to book.\n\n` +
          `Run \u0060launch-jarvis-browser.bat\u0060 once so I can drive your real signed-in Chrome, then ask me again.`,
      };
    }

    if (await session.captcha()) {
      return {
        ok: false,
        status: "blocked",
        city,
        url,
        message: `BookMyShow put up a bot check, so I stopped instead of pretending to book. Open ${url} and I'll retry.`,
      };
    }

    await dismissConsent(session);
    await ensureSheetClosed(session);
    let movieUrls = await findMovieUrls(session, movie, slugOf(city || candidates[0] || ""));

    // Self-recovery: a single failed pass is not a verdict. Rebuild the
    // session (fresh fingerprint), re-enter the city page and try again before
    // concluding the movie does not exist.
    if (!movieUrls.length) {
      console.log("[movie] first pass found nothing — rebuilding the session and retrying");
      await session.freshen();
      page = session.page;
      const retryCity = city || candidates[0];
      await session.goto(
        retryCity ? `https://in.bookmyshow.com/explore/movies-${slugOf(retryCity)}` : "https://in.bookmyshow.com/explore/movies"
      );
      await page.waitForTimeout(2200);
      if (retryCity) await chooseRegion(session, [retryCity, ...candidates]);
      await dismissErrorCard(session);
      await dismissConsent(session);
      await ensureSheetClosed(session);
      movieUrls = await findMovieUrls(session, movie, slugOf(retryCity || ""));
    }

    if (!movieUrls.length) {
      return {
        ok: false,
        status: "not-listed",
        city,
        url: session.url(),
        message:
          `I drove BookMyShow${city ? ` (${city})` : ""} twice and could not get past its search to “${movie}”. Nothing was booked.\n\n` +
          `Left you on: ${session.url()}${lastSearchDiag ? `\n\n_(${lastSearchDiag})_` : ""}`,
      };
    }

    // A title can have several listings; take the first one that is actually
    // bookable, not merely the best string match.
    let picked: { url: string; title: string; body: string; upcoming: boolean } | null = null;
    for (const candidateUrl of movieUrls.slice(0, 3)) {
      await session.goto(candidateUrl);
      await page.waitForTimeout(2400);
      const t = (await page.title().catch(() => "")) || "";
      const b = await page.evaluate(() => (document.body?.innerText || "").slice(0, 4000)).catch(() => "");
      const isUpcoming = /\b(upcoming|coming soon|releasing on|notify me)\b/i.test(b);
      picked = { url: session.url(), title: t, body: b, upcoming: isUpcoming };
      if (!isUpcoming) break;
    }
    if (!picked) {
      return {
        ok: false,
        status: "not-listed",
        city,
        url: session.url(),
        message: `I found listings for “${movie}” but none of them opened. Nothing was booked.`,
      };
    }
    url = picked.url;
    const title = picked.title;
    const body = picked.body;
    const movieTitle = (title.split("|")[0] || movie)
      .replace(/\s*\(\d{4}\).*$/, "")
      .replace(/\s*[-–]\s*Movie.*$/i, "")
      .replace(/Movie Tickets.*$/i, "")
      .trim();

    const upcoming = picked.upcoming;
    const bookable = /\b(book tickets|showtimes|select cinema|select show)\b/i.test(body) && !upcoming;

    // Leave the page up for the user; closing it immediately is what made the
    // old lane feel like it "did nothing".
    const keep = opts.keepOpenMs ?? 180_000;
    setTimeout(() => {
      void session?.close().catch(() => {});
    }, keep).unref?.();

    if (!upcoming) {
      // Real show + seat categories, chosen by nearest locality when possible.
      const show = await openShow(session, url, slugOf(city || candidates[0] || ""), [...candidates, ...geoCity]).catch(
        () => null
      );
      if (show) {
        const cats = show.categories.length
          ? show.categories.map((c) => `- **${c.name}** — ₹${c.price} · ${c.status.toLowerCase()}`).join("\n")
          : "- Seat categories were not readable on the page.";
        return {
          ok: true,
          status: "showtimes",
          movieTitle,
          city,
          url: show.url,
          message:
            `**${movieTitle}** — ${show.venue}, ${show.time}${city ? ` (${city})` : ""}` +
            (show.matched
              ? `\n_Chosen because it is the closest match to your area (${show.matched})._`
              : `\n_BookMyShow publishes no distance on the web list, so this is the earliest available show._`) +
            `\n\n${cats}` +
            (show.suggestion ? `\n\n**Seat pick:** ${show.suggestion} — mid-priced and available; centre rows of that block are the best view.` : "") +
            `\n\nI stopped at seat selection — nothing is paid. The seat map is open here: ${show.url}`,
        };
      }
    }

    if (upcoming) {
      return {
        ok: true,
        status: "upcoming",
        movieTitle,
        city,
        url,
        message:
          `**${movieTitle}** is listed on BookMyShow${city ? ` ${city}` : ""} as **upcoming** — tickets are not on sale yet, so there are no shows to book.\n\n` +
          `I left the page open: ${url}\n\nAsk me again once the booking window opens.`,
      };
    }

    return {
      ok: true,
      status: bookable ? "showtimes" : "upcoming",
      movieTitle,
      city,
      url,
      message: bookable
        ? `**${movieTitle}** — showtimes are listed${city ? ` in ${city}` : ""}. I opened the movie page and left it for you to pick the cinema and seats.\n\n${url}`
        : `I opened **${movieTitle}**${city ? ` (${city})` : ""}, but BookMyShow is not showing a bookable show list on that page.\n\n${url}`,
    };
  } catch (e: any) {
    return {
      ok: false,
      status: "error",
      city,
      url,
      message: `Movie booking failed: ${e?.message || e}`,
    };
  }
}
