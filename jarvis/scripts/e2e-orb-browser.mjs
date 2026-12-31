/**
 * End-to-end check for the orb's live-browser features, with real examples.
 *
 * Needs three things running:
 *   npm run dev                     (Jarvis server on :3000)
 *   launch-jarvis-browser.bat       (Chrome with debug port :9222)
 *   npm run orb:debug               (desktop orb with debug port :9228)
 *
 * The script starts its own tiny fixture site on :3456 when it is not up.
 * It drives the REAL orb window and the REAL Chrome tabs over DevTools.
 *
 *   node scripts/e2e-orb-browser.mjs
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const OUT = path.resolve("scratch", "orb-browser");
fs.mkdirSync(OUT, { recursive: true });
const FIX = "http://127.0.0.1:3456";
const ORB_PORT = process.env.JARVIS_ORB_DEBUG_PORT || "9228";
const CHROME_PORT = process.env.JARVIS_CHROME_DEBUG_PORT || "9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Never hang when something throws: the fixture HTTP server keeps the event
// loop alive, so an uncaught error would otherwise leave the script running.
process.on("uncaughtException", (e) => {
  console.error(e);
  process.exit(1);
});
process.on("unhandledRejection", (e) => {
  console.error(e);
  process.exit(1);
});

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${String(detail).slice(0, 180)}` : ""}`);
};

// ── 0. Fixture site ──────────────────────────────────────────────────────────
let fixtureUp = false;
try {
  fixtureUp = (await fetch(`${FIX}/article`, { signal: AbortSignal.timeout(1500) })).ok;
} catch {
  fixtureUp = false;
}
if (!fixtureUp) await import("./orb-browser-fixture.mjs");
const waitFixture = async () => {
  for (let i = 0; i < 30; i++) {
    try {
      if ((await fetch(`${FIX}/article`, { signal: AbortSignal.timeout(800) })).ok) return true;
    } catch {
      /* still starting */
    }
    await sleep(200);
  }
  return false;
};
if (!(await waitFixture())) throw new Error("fixture site did not start");

// ── 1. Chrome tabs (real fixture pages + real Wikipedia pages) ───────────────
const chrome = await chromium.connectOverCDP(`http://127.0.0.1:${CHROME_PORT}`);
const cctx = chrome.contexts()[0];
let existing = cctx.pages().filter((p) => !p.isClosed());
for (let i = 1; i < existing.length; i++) await existing[i].close().catch(() => {});
const first = existing[0] ?? (await cctx.newPage());

const open = async (url, reuse) => {
  const p = reuse ? first : await cctx.newPage();
  await p.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
  return p;
};
const articlePage = await open(`${FIX}/article`, true);
const formPage = await open(`${FIX}/form`);
const searchPage = await open(`${FIX}/search?q=coffee`);
const shopPage = await open(`${FIX}/shop`);
const parisPage = await open("https://en.wikipedia.org/wiki/Paris");
const tokyoPage = await open("https://en.wikipedia.org/wiki/Tokyo");
await articlePage.waitForLoadState("domcontentloaded").catch(() => {});
await tokyoPage.waitForLoadState("domcontentloaded").catch(() => {});
console.log(
  "Chrome tabs:",
  (await Promise.all([articlePage, formPage, searchPage, shopPage, parisPage, tokyoPage].map((p) => p.title().catch(() => "?")))).join(" | ")
);

// ── 2. The real orb window ───────────────────────────────────────────────────
const orbBrowser = await chromium.connectOverCDP(`http://127.0.0.1:${ORB_PORT}`);
const orbCtx = orbBrowser.contexts()[0];
const page =
  orbCtx.pages().find((p) => p.url().includes("/orb")) ?? orbCtx.pages()[0];
if (!page) throw new Error("no orb window page found on port " + ORB_PORT);

const KNOWN_NOISE = /fonts\.googleapis\.com|VoiceEngine|Electron Security Warning|face-api|status of 401|net::ERR_CONNECTION_(?:REFUSED|RESET)/;
const consoleErrors = [];
page.on("console", (m) => {
  if (m.type() !== "error" || KNOWN_NOISE.test(m.text())) return;
  consoleErrors.push(m.text().slice(0, 300));
});
page.on("pageerror", (e) => consoleErrors.push(String(e?.stack ?? e).slice(0, 300)));

await page.reload();
await page.waitForSelector("main.orb-surface", { timeout: 45_000 });
await page.locator('.jarvis-island:not([data-orb-state="booting"])').waitFor({ timeout: 30_000 });
await sleep(800);

const answerText = async () =>
  ((await page.locator(".orb-panel [data-orb-selectable]").innerText({ timeout: 1500 }).catch(() => "")) || "")
    .replace(/\s+/g, " ")
    .trim();
const dockText = async () => (await page.locator("[data-copy-dock]").textContent().catch(() => "")) || "";
const awareText = async () =>
  ((await page.locator(".orb-panel .orb-suggest").innerText({ timeout: 1500 }).catch(() => "")) || "").replace(/\s+/g, " ");

const waitUntil = async (fn, timeout = 20_000, step = 160) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(step);
  }
  return false;
};

const ensureComposer = async () => {
  const input = page.locator("main.orb-surface .orb-panel form input");
  if (await input.isVisible().catch(() => false)) return input;
  await page.locator(".island-glass canvas").click();
  await page.mouse.move(4, 260);
  await input.waitFor({ state: "visible", timeout: 6000 });
  return input;
};

const closeCard = async () => {
  const input = page.locator("main.orb-surface .orb-panel form input");
  if (await input.isVisible().catch(() => false)) {
    await input.press("Escape");
    await page.locator(".orb-panel").waitFor({ state: "detached", timeout: 4000 }).catch(() => {});
  }
  await sleep(250);
};

const askInOrb = async (text) => {
  const input = await ensureComposer();
  await input.fill(text);
  await input.press("Enter");
};

// Helper: run PowerShell to change the real Windows clipboard.
const setClipboard = (text) => {
  const safe = text.replace(/'/g, "''");
  execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", `Set-Clipboard -Value '${safe}'`],
    { windowsHide: true, timeout: 10_000 }
  );
};

// ── TEST 1: idle orb shows only the orb; page suggestions wait for a click ──
await articlePage.bringToFront();
await sleep(2800);
const idleOnly = await page.evaluate(() => ({
  aware: document.querySelectorAll("[data-aware-dock]").length,
  copy: document.querySelectorAll("[data-copy-dock]").length,
  panel: document.querySelectorAll(".orb-panel").length,
  orb: !!document.querySelector(".jarvis-island"),
}));
check(
  "idle orb shows only the orb (no suggestion panel when nothing is copied)",
  idleOnly.aware === 0 && idleOnly.copy === 0 && idleOnly.panel === 0 && idleOnly.orb,
  JSON.stringify(idleOnly)
);
await page.screenshot({ path: path.join(OUT, "01-idle-orb.png"), omitBackground: true });
await ensureComposer();
const awareArticle = await waitUntil(async () => {
  const t = await awareText();
  return /On this page/i.test(t) && /Summarise this page|Explain simply|Explain this page/i.test(t);
}, 18_000);
check("opening the orb shows the active page's suggestions", awareArticle, await awareText());
await page.screenshot({ path: path.join(OUT, "01b-aware-panel.png"), omitBackground: true });

// ── TEST 2: one-tap page summary (real model + real page) ────────────────────
await page.locator(".orb-panel .orb-suggest__chip", { hasText: /Summarise this page/i }).first().click();
const summarised = await waitUntil(async () => {
  const t = await answerText();
  return /coffee|brew|roast|water|grind/i.test(t) && t.length > 80;
}, 60_000);
const summaryText = (await answerText()).slice(0, 220);
check("page summary chip returns a real answer about the page", summarised, summaryText);
await page.screenshot({ path: path.join(OUT, "02-page-answer.png"), omitBackground: true });

// ── TEST 3: follow-up keeps page context ─────────────────────────────────────
const beforeFollow = await answerText();
let input = await ensureComposer();
await input.fill("and what is the golden ratio?");
await input.press("Enter");
const followOk = await waitUntil(async () => {
  const t = await answerText();
  return !!t && t !== beforeFollow && /16|sixteen/i.test(t);
}, 45_000);
check("follow-up question uses the same page context", followOk, (await answerText()).slice(0, 200));
await closeCard();

// ── TEST 4: awareness follows a tab change when the orb is open ──────────────
await formPage.bringToFront();
await ensureComposer();
const awareForm = await waitUntil(async () => {
  const t = await awareText();
  return /On this page/i.test(t) && /What does this form need|Fill this form/i.test(t);
}, 18_000);
check(
  "live awareness: changing the Chrome tab updates the panel suggestions",
  awareForm,
  (await awareText()).slice(0, 180)
);
await page.screenshot({ path: path.join(OUT, "03-aware-form.png"), omitBackground: true });

// ── TEST 5: ask across tabs ──────────────────────────────────────────────────
await askInOrb("which tab is about the capital of Japan?");
const crossOk = await waitUntil(async () => {
  const t = await answerText();
  return /Tokyo/i.test(t) && /Tab\s*\d/i.test(t);
}, 70_000);
check("cross-tab question names the right tab (Tokyo)", crossOk, (await answerText()).slice(0, 220));
await page.screenshot({ path: path.join(OUT, "04-cross-tab.png"), omitBackground: true });
await closeCard();

// ── TEST 6: copying text morphs the orb into the suggestion dock ─────────────
const COPIED =
  "Coffee brewing is the method of turning roasted coffee beans into a drink that people enjoy every morning around the world." +
  ` (${Date.now().toString(36)})`;
setClipboard(COPIED);
const dockShown = await waitUntil(async () => {
  const t = await dockText();
  return /Copied/.test(t) && /Explain/.test(t) && /Summarize/.test(t) && /Answer/.test(t) && !/Fix grammar|Translate|Shorten/.test(t);
}, 8000);
check(
  "copying plain text offers its own options (Explain / Summarize / Answer)",
  dockShown && (await page.locator("[data-copy-dock]").getAttribute("data-copy-kind")) === "text",
  (await dockText()).replace(/\s+/g, " ").slice(0, 160)
);
const morph = await page.evaluate(() => {
  const dock = document.querySelector("[data-copy-dock]");
  const chips = [...document.querySelectorAll("[data-copy-dock] .copy-chip")];
  let hidden = false;
  const island = document.querySelector(".jarvis-island");
  for (let el = island; el && el.tagName !== "MAIN"; el = el.parentElement) {
    const s = el.style;
    if (s && (s.opacity === "0" || /scale\(0\.5\)/.test(s.transform || ""))) hidden = true;
  }
  return {
    dockAnim: dock ? getComputedStyle(dock).animationName : "",
    chips: chips.length,
    chipsAnimated: chips.every((c) => getComputedStyle(c).animationName === "chip-fade"),
    islandHidden: hidden,
    sameSurface: dock
      ? getComputedStyle(dock).backgroundImage ===
        getComputedStyle(document.querySelector(".orb-panel") || dock).backgroundImage || !document.querySelector(".orb-panel")
      : false,
  };
});
check(
  "morph is simple and matches the normal panel (fade/slide in, chips stagger, orb hides)",
  /panel-flight/.test(morph.dockAnim) && morph.chips === 3 && morph.chipsAnimated && morph.islandHidden,
  JSON.stringify(morph)
);
await page.screenshot({ path: path.join(OUT, "05-copy-dock.png"), omitBackground: true });

await sleep(750);
const settledChips = await page.evaluate(() => {
  const chips = [...document.querySelectorAll("[data-copy-dock] .copy-chip")];
  return chips.length === 3 && chips.every((c) => getComputedStyle(c).opacity === "1");
});
check("all copy options are visible after the bloom settles", settledChips);
await page.screenshot({ path: path.join(OUT, "05b-copy-dock-settled.png"), omitBackground: true });

// ── TEST 6b: close folds the capsule back into the orb ───────────────────────
await page.locator("[data-copy-close]").click();
const closingAnim = await page.evaluate(() => {
  const d = document.querySelector("[data-copy-dock].is-closing");
  return d ? getComputedStyle(d).animationName : "";
});
const dockGone = await waitUntil(async () => (await page.locator("[data-copy-dock]").count()) === 0, 3000);
const orbBack = await page.evaluate(() => {
  let hidden = false;
  const island = document.querySelector(".jarvis-island");
  for (let el = island; el && el.tagName !== "MAIN"; el = el.parentElement) {
    const s = el.style;
    if (s && (s.opacity === "0" || /scale\(0\.5\)/.test(s.transform || ""))) hidden = true;
  }
  return { hidden, visible: !!island };
});
check(
  "close fades the panel away and brings the orb back",
  /dock-out/.test(closingAnim) && dockGone && orbBack.visible && !orbBack.hidden,
  JSON.stringify({ closingAnim, dockGone, orbBack })
);
await page.screenshot({ path: path.join(OUT, "06-dock-closed.png"), omitBackground: true });

// ── TEST 7: tapping a copy action answers for that copied text ───────────────
setClipboard(`${COPIED} Please. ${Date.now().toString(36)}`);
const dockAgain = await waitUntil(async () => {
  const t = await dockText();
  return /Copied/.test(t) && /Summarize/.test(t);
}, 8000);
check("copying again blooms the capsule back", dockAgain);
await page.locator("[data-copy-dock] .copy-chip", { hasText: "Summarize" }).click();
const summarized = await waitUntil(async () => {
  const t = await answerText();
  return /coffee|brew|beans|drink|morning/i.test(t) && t.length > 15;
}, 45_000);
const shortText = (await answerText()).trim();
check(
  "copy action 'Summarize' returns a summary of the copied text",
  summarized && shortText.length > 10,
  shortText.slice(0, 160)
);
const insertBtn = await page.locator("[data-orb-insert]").count();
check("answer from a copy action shows 'Insert back'", insertBtn === 1);
await page.screenshot({ path: path.join(OUT, "06-summarize-answer.png"), omitBackground: true });
await closeCard();

// ── TEST 7b: copied code offers "Fix code" / "Explain code" ──────────────────
const CODE = 'function reverse(str {\n  return str.split("").reverse().join("");\n}';
setClipboard(CODE);
const codeDock = await waitUntil(async () => {
  const t = await dockText();
  return /Code detected/.test(t) && /Fix/.test(t) && /Explain/.test(t) && /Optimize/.test(t) && /Test/.test(t) && !/Fix grammar|Reply|Summarize/.test(t);
}, 8000);
check(
  "copying code offers code options (Fix / Explain / Optimize / Test)",
  codeDock && (await page.locator("[data-copy-dock]").getAttribute("data-copy-kind")) === "code",
  (await dockText()).replace(/\s+/g, " ").slice(0, 180)
);
await sleep(750);
await page.screenshot({ path: path.join(OUT, "06b-copy-code.png"), omitBackground: true });
await page.locator("[data-copy-dock] [data-copy-action='fix']").click();
const codeFixed = await waitUntil(async () => {
  const t = await answerText();
  return /function\s+reverse\s*\(\s*\w+\s*\)/.test(t) && /reverse\(|join/i.test(t);
}, 45_000);
check("copy action 'Fix' returns corrected code", codeFixed, (await answerText()).slice(0, 170));
await page.screenshot({ path: path.join(OUT, "06c-code-fixed.png"), omitBackground: true });
await closeCard();

// ── TEST 7c: copied links offer to open them ─────────────────────────────────
setClipboard("http://127.0.0.1:3456/article");
const linkDock = await waitUntil(async () => {
  const t = await dockText();
  return /Website detected/.test(t) && /Open/.test(t) && /Summarize/.test(t) && /Research/.test(t) && /Extract information/.test(t) && !/Fix|Reply/.test(t);
}, 8000);
check(
  "copying a link offers link options (Open / Summarize / Research / Extract)",
  linkDock && (await page.locator("[data-copy-dock]").getAttribute("data-copy-kind")) === "url",
  (await dockText()).replace(/\s+/g, " ").slice(0, 160)
);
await sleep(750);
await page.screenshot({ path: path.join(OUT, "06d-copy-link.png"), omitBackground: true });
const tabsBeforeLink = cctx.pages().length;
await page.locator("[data-copy-dock] [data-copy-action='open']").click();
const openedLink = await waitUntil(async () => {
  const t = await answerText();
  return /Opened 1 link/i.test(t) && cctx.pages().length > tabsBeforeLink;
}, 20_000);
check(
  "copy action 'Open' opens the link in a new tab",
  openedLink,
  `${(await answerText()).slice(0, 80)} | tabs ${tabsBeforeLink} → ${cctx.pages().length}`
);
await closeCard();

setClipboard("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
const ytDock = await waitUntil(async () => {
  const t = await dockText();
  return /Video detected/.test(t) && /Open/.test(t) && /Summarize/.test(t) && /Key points/.test(t);
}, 8000);
check(
  "copying a YouTube link offers video options (Open / Summarize / Key points)",
  ytDock && (await page.locator("[data-copy-dock]").getAttribute("data-copy-kind")) === "youtube",
  (await dockText()).replace(/\s+/g, " ").slice(0, 160)
);
await page.locator("[data-copy-close]").click();
await waitUntil(async () => (await page.locator("[data-copy-dock]").count()) === 0, 3000);

// ── TEST 8: selected text in the page raises the same dock ───────────────────
await shopPage.bringToFront();
await shopPage.evaluate(() => {
  const p = document.querySelector("main p");
  if (!p) return;
  const r = document.createRange();
  r.selectNodeContents(p);
  const s = window.getSelection();
  s.removeAllRanges();
  s.addRange(r);
});
const selectedDock = await waitUntil(async () => {
  const t = await dockText();
  return /Selected/.test(t) && /Explain/.test(t) && /rupees/i.test(t);
}, 10_000);
check("selecting text on a page raises the dock with 'Selected'", selectedDock, (await dockText()).replace(/\s+/g, " ").slice(0, 140));
await page.locator("[data-copy-dock] [data-copy-action='explain']").click();
const explained = await waitUntil(async () => {
  const t = await answerText();
  return /grinder|coffee|rupee|4[,.]?999|price|rating/i.test(t) && t.length > 30 && !/could not reach a model/i.test(t);
}, 45_000);
check("selection action 'Explain' answers about the selected text", explained, (await answerText()).slice(0, 180));
await page.screenshot({ path: path.join(OUT, "07-selection-explain.png"), omitBackground: true });
await closeCard();

// ── TEST 8b: "Insert back" replaces the selection where it came from ─────────
await formPage.bringToFront();
const ORIG_MSG = "Hello team, i has a question about the grindr size and water temprature for my new coffee maker. Thanks";
await formPage.evaluate((msg) => {
  const ta = document.getElementById("message");
  ta.focus();
  ta.value = msg;
  ta.setSelectionRange(0, msg.length);
}, ORIG_MSG);
const msgDock = await waitUntil(async () => {
  const t = await dockText();
  return /Selected/.test(t) && /Message detected/.test(t) && /Improve/.test(t) && /Make professional/.test(t);
}, 10_000);
check(
  "selecting a message offers message options (Reply / Improve / Make professional / Summarize)",
  msgDock && (await page.locator("[data-copy-dock]").getAttribute("data-copy-kind")) === "message",
  (await dockText()).replace(/\s+/g, " ").slice(0, 170)
);
await page.locator("[data-copy-dock] [data-copy-action='improve']").click();
const improved = await waitUntil(async () => {
  const t = await answerText();
  return /coffee|maker|temperature|grinder/i.test(t) && t.length > 25;
}, 45_000);
check("copy action 'Improve' rewrites the selected message", improved, (await answerText()).slice(0, 170));
const insertBackBtn = page.locator("[data-orb-insert]");
check("rewritten message shows 'Insert back'", (await insertBackBtn.count()) === 1);
await insertBackBtn.click();
const replaced = await waitUntil(async () => {
  const v = await formPage.evaluate(() => document.getElementById("message").value);
  return v !== ORIG_MSG && /coffee|maker|temperature|grinder/i.test(v) && /[Hh]ello|[Hh]i\b/.test(v);
}, 12_000);
const insertedValue = await formPage.evaluate(() => document.getElementById("message").value);
const insertDebug = await page.evaluate(() => window.__jarvisInsertDebug || null);
check(
  "'Insert back' writes the result into the page field it came from",
  replaced,
  `${insertedValue.slice(0, 80)} | ${JSON.stringify(insertDebug)}`
);
await page.screenshot({ path: path.join(OUT, "07b-insert-back.png"), omitBackground: true });
const dockAfterInsert = await sleep(2200).then(async () => (await page.locator("[data-copy-dock]").count()) === 0);
check("inserting back does not raise the copy dock again", dockAfterInsert);
await closeCard();

// ── TEST 8c: "Insert back" into a contenteditable note ──────────────────────
await formPage.bringToFront();
await formPage.evaluate(() => {
  const note = document.getElementById("note");
  note.focus();
  const r = document.createRange();
  r.selectNodeContents(note);
  const s = window.getSelection();
  s.removeAllRanges();
  s.addRange(r);
});
const noteDock = await waitUntil(async () => {
  const t = await dockText();
  return /Selected/.test(t) && /too fine for a French press/i.test(t);
}, 10_000);
check("selecting text in a contenteditable note raises the dock", noteDock, (await dockText()).replace(/\s+/g, " ").slice(0, 140));
await page.locator("[data-copy-dock] [data-copy-action='explain']").click();
const noteExplained = await waitUntil(async () => {
  const t = await answerText();
  return /grind|french press|water|temperature/i.test(t) && t.length > 30 && !/could not reach a model/i.test(t);
}, 45_000);
check("selection action 'Explain' answers for the note text", noteExplained, (await answerText()).slice(0, 150));
await page.locator("[data-orb-insert]").click();
const noteReplaced = await waitUntil(async () => {
  const v = await formPage.evaluate(() => document.getElementById("note").innerText);
  return !/too fine for a French press and the water is too hot/i.test(v) && /grind|french press|water|temperature/i.test(v);
}, 12_000);
const noteNow = await formPage.evaluate(() => document.getElementById("note").innerText);
check("'Insert back' replaces the text in a contenteditable note", noteReplaced, noteNow.slice(0, 140));
await closeCard();

// ── TEST 8d: "Insert back" pastes via Ctrl+V into the source app window ──────
await formPage.bringToFront();
await formPage.evaluate(() => {
  const ta = document.getElementById("message");
  ta.focus();
  ta.value = "";
  ta.setSelectionRange(0, 0);
});
// Make the debug Chrome window the OS foreground window so the orb records it
// as the app the copy came from, then copy a message that is not selected in
// the page: the only way back in is Ctrl+V through the window handle.
execFileSync(
  "powershell.exe",
  ["-NoProfile", "-NonInteractive", "-Command", "$ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate('Contact the Coffee Desk')"],
  { windowsHide: true, timeout: 8000 }
);
await sleep(700);
const WIN_MSG =
  "Hello team, i has a question about the grindr size and water temprature for my new coffee maker. Thanks" +
  " " + Date.now().toString(36);
setClipboard(WIN_MSG);
const winDock = await waitUntil(async () => {
  const t = await dockText();
  const src = await page.locator("[data-copy-dock]").getAttribute("data-copy-source").catch(() => "");
  return /Copied/.test(t) && /Message detected/.test(t) && /Improve/.test(t) && src === "clipboard";
}, 8000);
check("copying a message from an app offers clipboard message options", winDock, (await dockText()).replace(/\s+/g, " ").slice(0, 150));
await page.locator("[data-copy-dock] [data-copy-action='improve']").click();
const winImproved = await waitUntil(async () => {
  const t = await answerText();
  return /grind|maker|temperature|grindr/i.test(t) && t.length > 25 && !/could not reach a model/i.test(t);
}, 45_000);
check("copy action 'Improve' rewrites the copied message", winImproved, (await answerText()).slice(0, 150));
await page.locator("[data-orb-insert]").click();
const pastedInChrome = await waitUntil(async () => {
  const v = await formPage.evaluate(() => document.getElementById("message").value);
  return v.length > 25 && /grind|maker|temperature/i.test(v);
}, 12_000);
const pastedVal = await formPage.evaluate(() => document.getElementById("message").value);
const insertDbg = await page.evaluate(() => window.__jarvisInsertDebug || null);
check(
  "'Insert back' pastes the result into the source app window (Ctrl+V)",
  pastedInChrome,
  `${pastedVal.slice(0, 90)} | ${JSON.stringify(insertDbg).slice(0, 220)}`
);
await page.screenshot({ path: path.join(OUT, "07c-insert-app.png"), omitBackground: true });
await closeCard();

// ── TEST 9: browser action preview → blue ring → auto-run (fill) ─────────────
await formPage.bringToFront();
await formPage.fill("#name", "").catch(() => {});
await askInOrb("Fill the name field with Ada Lovelace");
const planShown = await waitUntil(async () => (await page.locator("[data-act-plan]").count()) > 0, 25_000);
const planInfo = await page.evaluate(() => {
  const el = document.querySelector("[data-act-plan]");
  return el ? { risk: el.getAttribute("data-act-risk"), text: (el.textContent || "").replace(/\s+/g, " ").slice(0, 140) } : null;
});
const ring = await waitUntil(async () => (await formPage.locator('[data-jv-ring="ring"]').count()) > 0, 3000);
check(
  "action plan highlights the target with a blue ring and asks nothing for a safe step",
  planShown && planInfo?.risk === "low" && ring && /Ada Lovelace|name/i.test(planInfo?.text || ""),
  JSON.stringify({ plan: planInfo, ring })
);
await page.screenshot({ path: path.join(OUT, "08-act-preview.png"), omitBackground: true });
const fillDone = await waitUntil(async () => {
  const t = await answerText();
  const v = await formPage.inputValue("#name").catch(() => "");
  return /Done\./i.test(t) && v === "Ada Lovelace";
}, 15_000);
check("safe browser action auto-runs after the preview and fills the field", fillDone, (await answerText()).slice(0, 160));

// ── TEST 10: select option + type & press Enter ──────────────────────────────
input = await ensureComposer();
await input.fill("choose Equipment as the topic");
await input.press("Enter");
const selectDone = await waitUntil(async () => {
  const t = await answerText();
  const v = await formPage.inputValue("#topic").catch(() => "");
  return /Done\./i.test(t) && v === "Equipment";
}, 30_000);
check("browser action selects a dropdown option", selectDone, `topic=${await formPage.inputValue("#topic").catch(() => "?")}`);

await searchPage.bringToFront();
input = await ensureComposer();
await input.fill("type latte in the search box and press Enter");
await input.press("Enter");
const typedDone = await waitUntil(async () => {
  const u = searchPage.url();
  const t = await answerText();
  return /Done\./i.test(t) && /q=latte/.test(u);
}, 30_000);
check("browser action types into a field and presses Enter", typedDone, await searchPage.url());

// ── TEST 11: open a URL in a new tab (instant) ───────────────────────────────
const beforeTabs = cctx.pages().length;
input = await ensureComposer();
await input.fill("open https://example.com in a new tab");
await input.press("Enter");
const newTabOk = await waitUntil(async () => {
  const t = await answerText();
  const pages = cctx.pages();
  return /Done\./i.test(t) && pages.length > beforeTabs && pages.some((p) => p.url().includes("example.com"));
}, 20_000);
check("'open ... in a new tab' runs at once", newTabOk, `tabs ${beforeTabs} → ${cctx.pages().length}`);

// ── TEST 12: risky action waits for confirmation, cancel does nothing ────────
await formPage.bringToFront();
input = await ensureComposer();
await input.fill("click Delete account");
await input.press("Enter");
const riskyShown = await waitUntil(
  async () => (await page.locator('[data-act-plan][data-act-risk="high"]').count()) > 0,
  25_000
);
const riskyText = (await page.locator("[data-act-plan]").textContent().catch(() => "")).replace(/\s+/g, " ").slice(0, 160);
check("risky action (Delete account) opens a confirm gate", riskyShown && /Delete account/i.test(riskyText), riskyText);
await page.screenshot({ path: path.join(OUT, "09-risky-confirm.png"), omitBackground: true });
await sleep(2300);
const stillWaiting = (await page.locator('[data-act-plan][data-act-risk="high"]').count()) > 0;
const statusBefore = (await formPage.locator("#status").textContent().catch(() => "")) || "";
check("risky action does NOT run on its own", stillWaiting && !/Account deleted/.test(statusBefore), `waiting=${stillWaiting}`);
await page.locator("[data-act-cancel]").click();
const cancelled = await waitUntil(async () => (await page.locator("[data-act-plan]").count()) === 0, 5000);
await sleep(600);
const statusAfter = (await formPage.locator("#status").textContent().catch(() => "")) || "";
check("cancelling the gate leaves the page untouched", cancelled && !/Account deleted/.test(statusAfter), `status="${statusAfter}"`);

// ── TEST 13: confirming a risky action runs it ───────────────────────────────
input = await ensureComposer();
await input.fill("click Send message");
await input.press("Enter");
const risky2 = await waitUntil(
  async () => (await page.locator('[data-act-plan][data-act-risk="high"]').count()) > 0,
  25_000
);
await page.locator("[data-act-confirm]").click();
const confirmed = await waitUntil(async () => {
  const st = (await formPage.locator("#status").textContent().catch(() => "")) || "";
  const t = await answerText();
  return /message saved/i.test(st) && /Done\./i.test(t);
}, 20_000);
check("confirming runs the risky action", risky2 && confirmed, `status="${(await formPage.locator("#status").textContent().catch(() => "")) || ""}"`);
await page.screenshot({ path: path.join(OUT, "10-confirmed-done.png"), omitBackground: true });

// ── Wiring checks ────────────────────────────────────────────────────────────
check("no unexpected console errors in the orb window", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));

await orbBrowser.close();
await chrome.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed — screenshots in ${OUT}`);
process.exit(failed.length === 0 ? 0 : 1);
