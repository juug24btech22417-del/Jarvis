// End-to-end check for the redesigned stealth overlay.
//
// Launches the real Electron shell (capture-exempt window) against a running
// Jarvis dev server, drives the page through the Chrome DevTools Protocol, and
// exercises the real answer model, the real transcription endpoint and the real
// system-audio capture path (no microphone required).
//
//   JARVIS_E2E_URL=http://localhost:3001/stealth?host=electron&test=1 \
//   node scripts/e2e-overlay.mjs
//
// Screenshots land in overlay-e2e-shots/ for a visual check.

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const BASE_URL = process.env.JARVIS_E2E_URL || "http://localhost:3000/stealth?host=electron&test=1";
const DEBUG_PORT = process.env.JARVIS_OVERLAY_DEBUG_PORT || "9228";
const APP_DIR = path.resolve(import.meta.dirname, "..");
const SHOTS = path.join(APP_DIR, "overlay-e2e-shots");
mkdirSync(SHOTS, { recursive: true });

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(400);
  }
  throw new Error(`timed out after ${timeoutMs}ms waiting for ${label}${last instanceof Error ? ` (${last.message})` : ""}`);
}

async function main() {
  // ── 1. Launch the real Electron shell ────────────────────────────────────
  const electronExe = path.join(APP_DIR, "node_modules", "electron", "dist", "electron.exe");
  const child = spawn(electronExe, [path.join("overlay", "main.js")], {
    cwd: APP_DIR,
    env: {
      ...process.env,
      JARVIS_OVERLAY_DEBUG: "1",
      JARVIS_OVERLAY_DEBUG_PORT: DEBUG_PORT,
      JARVIS_OVERLAY_URL: BASE_URL,
      JARVIS_OVERLAY_WIDTH: "480",
      JARVIS_OVERLAY_HEIGHT: "740",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let electronLog = "";
  child.stdout.on("data", (d) => (electronLog += d.toString()));
  child.stderr.on("data", (d) => (electronLog += d.toString()));

  try {
    await waitFor(async () => {
      const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`).catch(() => null);
      return !!res?.ok;
    }, 20000, "Electron CDP endpoint");
    await sleep(1500);

    let browser = null;
    let page = null;
    await waitFor(async () => {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${DEBUG_PORT}`);
      const ctx = browser.contexts()[0];
      const pages = ctx ? ctx.pages() : [];
      page = pages.find((p) => p.url().includes("/stealth")) || pages[0] || null;
      return page || null;
    }, 25000, "the overlay page over CDP");
    const consoleErrors = [];
    page.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(m.text());
    });
    page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));

    await page.waitForSelector(".ov-root", { timeout: 30000 });
    console.log(`\nPage loaded: ${page.url()}`);

    const shot = async (name) => {
      await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
    };
    const text = async (sel) => (await page.locator(sel).first().textContent().catch(() => "")) || "";
    const currentAnswer = async () =>
      (await page.evaluate(() => {
        const root = document.querySelector(".ov-answer-wrap");
        if (!root) return "";
        const paras = [...root.querySelectorAll(".ov-answer p")].map((n) => n.textContent || "");
        return paras.join("\n").trim();
      })) || "";

    const dumpState = async () => {
      const state = await page.evaluate(() => ({
        status: document.querySelector(".ov-status")?.textContent,
        question: document.querySelector(".ov-question")?.textContent,
        answer: document.querySelector(".ov-answer")?.textContent,
        caret: document.querySelectorAll(".ov-caret").length,
        busy: !!document.querySelector(".ov-thinking"),
        prep: document.querySelector(".ov-prep-chip")?.textContent,
      }));
      return JSON.stringify(state).slice(0, 400);
    };

    const waitAnswer = async (minLen = 12, timeout = 45000) => {
      try {
        await waitFor(async () => {
          const streaming = await page.locator(".ov-caret").count();
          const txt = await currentAnswer();
          return !streaming && txt.length >= minLen ? txt : null;
        }, timeout, "a finished answer");
      } catch (e) {
        throw new Error(`${e.message} — state: ${await dumpState()}`);
      }
      return currentAnswer();
    };

    // ── 2. Shell: capture-exempt badge, window loaded ──────────────────────
    await waitFor(async () => /Hidden from share/i.test(await text(".ov-badge")) || (await page.evaluate(() => !!window.jarvisOverlay)), 8000, "shell status");
    await sleep(400);
    const badge = await text(".ov-badge");
    record("window reports hidden from screen share", /Hidden from share/i.test(badge), badge.trim());
    const affinity = await page.evaluate(() => window.jarvisOverlay?.getStatus?.());
    record("Windows affinity is WDA_EXCLUDEFROMCAPTURE", affinity?.value === 0x11, JSON.stringify(affinity));
    record("shell bridge is present", await page.evaluate(() => window.jarvisOverlay?.host === "electron"));

    const title = await text(".ov-wordmark");
    record("header shows the Jarvis wordmark and state", /jarvis/i.test(title.trim()) && /Ready|Listening|Thinking|Muted/.test(await text(".ov-state-text")));
    const ctxBar = await text(".ov-ctxbar");
    record("context bar shows answer style and what Jarvis knows", /General · Brief · Quick/i.test(ctxBar) && /notes|fact/i.test(ctxBar), ctxBar.replace(/\s+/g, " ").trim());
    await shot("01-idle");

    // ── 3. Type a question in the box; real model answers ──────────────────
    const askInput = page.locator(".ov-input");
    await askInput.fill("What is the capital of France?");
    await askInput.press("Enter");
    let answer = await waitAnswer(3);
    record("typed question gets a real answer", /paris/i.test(answer), answer.replace(/\s+/g, " ").slice(0, 100));
    record("answer does not leak the meta sentinel", !answer.includes("JARVIS_META"));
    record("question is shown above the answer", /capital of France/i.test(await text(".ov-question")));
    record("answer actions are visible", (await page.locator(".ov-answer-actions .ov-link-btn").count()) >= 3);
    await shot("02-answer");

    // ── 4. Settings drawer: every tab opens and holds its controls ─────────
    await page.locator(".ov-head .ov-icon-btn").first().click();
    await page.waitForSelector(".ov-drawer", { timeout: 5000 });
    record("settings drawer opens on the Answer tab", (await page.locator(".ov-tab.is-active").textContent()) === "Answer");
    record("mode list has all 7 modes", (await page.locator(".ov-mode-list").first().locator(".ov-mode").count()) === 7);
    record("length selector has 3 choices", (await page.locator(".ov-seg").first().locator("button").count()) === 3);
    await shot("03-settings-answer");

    // Pick TECHNICAL mode through the UI, then ask a code question.
    const modeList = page.locator(".ov-mode-list").first();
    await modeList.locator(".ov-mode", { hasText: "TECHNICAL" }).click();
    record("picking a mode sets it active", /TECHNICAL/i.test((await modeList.locator(".ov-mode.is-active").first().textContent()) || ""));
    await page.locator(".ov-tab", { hasText: "Context" }).click();
    await page.locator(".ov-textarea").fill("My name is Dhruv and I am preparing for a backend engineering interview.");
    record("context notes are accepted", (await page.locator(".ov-textarea").inputValue()).includes("Dhruv"));
    await page.locator(".ov-tab", { hasText: "Listening" }).click();
    record("triggers are configurable", (await page.locator(".ov-trigger").count()) === 5);
    record("opacity control exists", (await page.locator(".ov-opacity input").count()) === 1);
    await shot("04-settings-listening");
    await page.locator(".ov-tab", { hasText: "Privacy" }).click();
    record("privacy tab states the screen-share status", /Hidden from screen sharing/i.test(await text(".ov-shield-card")));
    await shot("05-settings-privacy");
    await page.locator(".ov-tab", { hasText: "Keys" }).click();
    record("keys tab lists the global shortcuts", (await page.locator(".ov-key-row").count()) >= 10);
    await shot("06-settings-keys");
    await page.locator(".ov-head .ov-icon-btn").first().click(); // close drawer
    await page.waitForSelector(".ov-drawer", { state: "detached", timeout: 5000 });

    // ── 5. Code question in TECHNICAL mode ─────────────────────────────────
    await askInput.fill("Write a JavaScript function that reverses a string.");
    await askInput.press("Enter");
    answer = await waitAnswer(20);
    record("code question returns an answer", answer.length > 20, answer.replace(/\s+/g, " ").slice(0, 90));
    const hasCode = (await page.locator(".ov-answer .ov-code").count()) > 0 || /function|reverse|=>/.test(answer);
    record("code answer includes a code block", hasCode);
    await shot("07-code-answer");

    // ── 6. Proactive brain: auto question, prep chip, earlier list ─────────
    const seam = () => page.evaluate(() => window.jarvisOverlayTest?.brain?.());
    const before = await seam();

    await page.evaluate(() =>
      window.jarvisOverlayTest.hear("system", "What is the capital of Germany?")
    );
    await waitFor(async () => {
      const b = await seam();
      return b.exchanges.length > before.exchanges.length && b.status === "Ready" && (await currentAnswer()).length > 0 ? b : null;
    }, 45000, "auto answer to a heard question");
    answer = await currentAnswer();
    record("a heard question is answered automatically", /berlin/i.test(answer), `${answer.replace(/\s+/g, " ").slice(0, 100)} | status: ${(await seam()).status}`);

    // A term mention with default triggers (term = prep) must NOT interrupt.
    const mid = await seam();
    await page.evaluate(() =>
      window.jarvisOverlayTest.hear("system", "We are moving the whole data pipeline to Kubernetes and Kafka next quarter.")
    );
    await waitFor(async () => (await page.locator(".ov-prep-chip.is-ready").count()) > 0, 45000, "a prepared suggestion chip");
    record("a term mention is prepared quietly, not answered", (await seam()).exchanges.length === mid.exchanges.length);
    const chipText = await text(".ov-prep-chip");
    record("prepared chip names the suggestion", /kubernetes|kafka/i.test(chipText), chipText.replace(/\s+/g, " ").slice(0, 80));
    await shot("08-prepared-chip");
    await page.locator(".ov-prep-chip.is-ready").first().click();
    await waitFor(async () => (await seam()).exchanges.length === mid.exchanges.length + 1, 5000, "chip to open its answer");
    record("tapping the chip shows the prepared answer", (await currentAnswer()).length > 3);
    record("older answers move to Earlier", (await page.locator(".ov-earlier-item").count()) >= 1);

    // ── 7. Summary button ──────────────────────────────────────────────────
    await page.locator(".ov-subactions .ov-text-btn", { hasText: "Summary" }).click();
    await waitFor(async () => {
      const q = await text(".ov-question");
      return /Summary of this conversation/i.test(q) && (await currentAnswer()).length > 20 && (await page.locator(".ov-caret").count()) === 0;
    }, 45000, "conversation summary");
    record("summary answers with a real summary", (await currentAnswer()).length > 20);
    await shot("09-summary");

    // ── 8. Real listening on a machine with no working mic ─────────────────
    await page.locator(".ov-btn-listen").click();
    await waitFor(async () => {
      const b = await seam();
      return b.listening ? b : null;
    }, 15000, "listening to start");
    await waitFor(async () => /Listening to the call/i.test(await text(".ov-status")), 12000, "listening status line");
    const statusLine = await text(".ov-status");
    const brain = await seam();
    record("Start listening opens the call audio with no mic required", brain.listening === true, `status: ${statusLine.trim()}`);
    record(
      "listening status reports call audio and no mic error",
      /Listening to the call audio|Listening to the call and your microphone/i.test(statusLine) && !/no device|not found|microphone:/i.test(statusLine),
      statusLine.trim()
    );
    await page.locator(".ov-head .ov-icon-btn").first().click();
    await page.locator(".ov-tab", { hasText: "Listening" }).click();
    const ears = await page.evaluate(() =>
      [...document.querySelectorAll(".ov-ear")].map((row) => ({
        name: row.querySelector(".ov-ear-name")?.textContent,
        live: row.querySelector(".ov-ear-dot")?.getAttribute("data-live"),
        off: row.querySelector(".ov-ear-off")?.textContent,
      }))
    );
    record("call audio ear is live", ears[0]?.live === "1", JSON.stringify(ears));
    await shot("10-listening-live");
    await page.locator(".ov-head .ov-icon-btn").first().click();

    // ── 9. Real speech through the speakers -> system audio -> Whisper ─────
    const turnsBefore = (await seam()).turns;
    const tts = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Rate = 0; $s.Volume = 100; $s.Speak('What is the capital of Japan? Please answer with just the city name.'); $s.Dispose()",
      ],
      { timeout: 30000 }
    );
    let heard = null;
    try {
      heard = await waitFor(async () => {
        const b = await seam();
        if (b.turns > turnsBefore) {
          const caption = await text(".ov-caption-text");
          return caption || `turns=${b.turns}`;
        }
        return null;
      }, 45000, "speech through system audio to be transcribed");
    } catch (e) {
      heard = `not heard: ${e.message}`;
    }
    record("spoken audio from the speakers is transcribed live", !String(heard).startsWith("not heard"), String(heard).slice(0, 120));
    if (!String(heard).startsWith("not heard")) {
      // The spoken line is a direct question, so the trigger answers it too.
      try {
        await waitFor(async () => {
          const txt = await currentAnswer();
          const streaming = await page.locator(".ov-caret").count();
          return !streaming && /tokyo/i.test(txt) ? txt : null;
        }, 45000, "spoken question to be answered");
        record("spoken question is answered with Tokyo", true, (await currentAnswer()).replace(/\s+/g, " ").slice(0, 80));
      } catch {
        const txt = await currentAnswer();
        record("spoken question is answered with Tokyo", false, txt.replace(/\s+/g, " ").slice(0, 120));
      }
      await shot("11-voice-answer");
    }

    // Stop listening.
    await page.locator(".ov-btn-listen").click();
    await waitFor(async () => (await seam()).listening === false, 5000, "listening to stop");
    record("Stop listening closes the ears", true);

    // ── 10. Resized layouts keep their alignment ───────────────────────────
    const sizes = [[340, 620, "narrow"], [280, 520, "tiny"], [700, 460, "wide"]];
    for (const [w, h, name] of sizes) {
      await page.evaluate(([width, height]) => window.jarvisOverlay.setBounds({ x: 40, y: 40, width, height }), [w, h]);
      await sleep(450);
      const overflow = await page.evaluate(() => {
        const root = document.querySelector(".ov-root");
        const vw = window.innerWidth;
        const bad = [];
        for (const el of root.querySelectorAll("*")) {
          if (el.closest(".ov-rz") || el.closest(".ov-prep-list")) continue;
          const r = el.getBoundingClientRect();
          if (r.width > 0 && (r.right > vw + 1 || r.left < -1)) {
            bad.push(`${String(el.className).slice(0, 32)}[${Math.round(r.left)}..${Math.round(r.right)}]`);
          }
        }
        return { vw, scrollW: root.scrollWidth, bad: bad.slice(0, 4) };
      });
      record(`main panel fits at ${w}x${h} without overflow`, overflow.bad.length === 0 && overflow.scrollW <= w + 1, JSON.stringify(overflow));
      await shot(`12-${name}-${w}x${h}`);

      await page.locator(".ov-head .ov-icon-btn").first().click();
      await page.waitForSelector(".ov-drawer", { timeout: 3000 });
      await page.locator(".ov-tab", { hasText: "Listening" }).click();
      await sleep(150);
      const drawerOverflow = await page.evaluate(() => {
        const vw = window.innerWidth;
        const bad = [];
        for (const el of document.querySelectorAll(".ov-drawer *")) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && (r.right > vw + 1 || r.left < -1)) {
            bad.push(`${String(el.className).slice(0, 32)}[${Math.round(r.left)}..${Math.round(r.right)}]`);
          }
        }
        return bad.slice(0, 4);
      });
      record(`settings drawer fits at ${w}x${h}`, drawerOverflow.length === 0, JSON.stringify(drawerOverflow));
      await shot(`13-${name}-settings-${w}x${h}`);
      await page.locator(".ov-head .ov-icon-btn").first().click();
      await page.waitForSelector(".ov-drawer", { state: "detached", timeout: 3000 });
    }
    await page.evaluate(() => window.jarvisOverlay.setBounds({ x: 40, y: 40, width: 480, height: 740 }));

    // ── 11. No uncaught errors ─────────────────────────────────────────────
    const realErrors = consoleErrors.filter((e) => !/favicon|Download the React DevTools/i.test(e));
    record("no uncaught page errors", realErrors.length === 0, realErrors.slice(0, 2).join(" | ").slice(0, 160));

    writeFileSync(path.join(SHOTS, "console.log"), consoleErrors.join("\n"), "utf8");
    await browser.close().catch(() => {});
  } finally {
    child.kill();
    await sleep(500);
    writeFileSync(path.join(SHOTS, "electron.log"), electronLog, "utf8");
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  if (failed.length) {
    console.log("Electron log tail:\n" + electronLog.split("\n").slice(-15).join("\n"));
    process.exit(1);
  }
}

main().catch((e) => {
  console.error("E2E crashed:", e);
  process.exit(1);
});
