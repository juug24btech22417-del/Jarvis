/**
 * End-to-end check for the orb's copy button and searchable conversation log.
 *
 *   npm run orb:debug      (in one terminal)
 *   node scripts/e2e-orb-history.mjs
 *
 * It drives the real Electron window over CDP, asks the real app a question
 * (the offline time lane, so no provider is needed), then:
 *   - clicks Copy and reads the OS clipboard back to prove the text landed
 *   - opens History, searches it, opens an older reply, and returns
 */

import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const PORT = process.env.JARVIS_ORB_DEBUG_PORT || "9228";
const OUT = path.resolve("scratch", "orb");
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function clipboard() {
  try {
    return execFileSync("powershell", ["-NoProfile", "-Command", "Get-Clipboard -Raw"], {
      encoding: "utf8",
      timeout: 15_000,
    }).replace(/\r\n/g, "\n").trim();
  } catch {
    return "";
  }
}

async function connect() {
  const deadline = Date.now() + 40_000;
  let lastErr = "";
  while (Date.now() < deadline) {
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    } catch (e) {
      lastErr = e.message;
      await sleep(700);
    }
  }
  throw new Error(`could not reach the orb's debug port ${PORT}: ${lastErr}`);
}

const browser = await connect();
const context = browser.contexts()[0];
const page = context.pages().find((p) => p.url().includes("/orb")) ?? context.pages()[0];
if (!page) throw new Error("the orb window has no page");
// Reload so the checks run against the code on disk, not whatever the renderer
// was holding before the latest edit.
await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
await page.waitForSelector("main.orb-surface", { timeout: 45_000 });
await sleep(1200);

// ── 1. Ask something real, through the real pipeline ─────────────────────
await page.locator('div.group.relative.mt-3').first().click();
const input = page.locator('form input[type="text"], form input:not([type])').first();
await input.waitFor({ timeout: 10_000 });
await input.fill("what time is it");
await input.press("Enter");

let reply = "";
const deadline = Date.now() + 45_000;
while (Date.now() < deadline) {
  const text = (await page.locator("[data-orb-selectable]").first().innerText().catch(() => "")) || "";
  if (text.length > 4 && !/thinking/i.test(text)) {
    reply = text.trim();
    break;
  }
  await sleep(700);
}
check("a real reply arrived in the orb", reply.length > 4, reply.slice(0, 90));
await page.screenshot({ path: path.join(OUT, "history-1-reply.png") });

// ── 2. Copy ──────────────────────────────────────────────────────────────
const copyBtn = page.locator("[data-orb-copy]").first();
check("Copy button is present", (await copyBtn.count()) === 1);
if ((await copyBtn.count()) === 1) {
  // Prove the clipboard actually changed: put a sentinel there first.
  execFileSync("powershell", ["-NoProfile", "-Command", "Set-Clipboard -Value 'JARVIS_SENTINEL'"], {
    timeout: 15_000,
  });
  await copyBtn.click();
  await page
    .waitForFunction(() => /copied/i.test(document.querySelector("[data-orb-copy]")?.textContent || ""), null, {
      timeout: 4000,
    })
    .catch(() => {});
  const clip = clipboard();
  check("clipboard holds the reply, not the placeholder", clip === reply && clip !== "JARVIS_SENTINEL", `${clip.slice(0, 80)}`);
  const label = (await copyBtn.innerText()).trim();
  check("button confirms the copy", /copied/i.test(label), label);
}

// ── 3. History ───────────────────────────────────────────────────────────
const historyBtn = page.locator("[data-orb-history]").first();
check("History button is present", (await historyBtn.count()) === 1);
if ((await historyBtn.count()) === 1) {
  await historyBtn.click();
  const search = page.locator('input[placeholder="Search this conversation…"]');
  await search.waitFor({ timeout: 8_000 });
  const all = await page.locator("div[data-orb-hit] > div.no-scrollbar > button").count();
  check("history lists the conversation", all >= 2, `${all} entries`);

  await search.fill("time");
  await sleep(400);
  const filtered = await page.locator("div[data-orb-hit] > div.no-scrollbar > button").count();
  check("search narrows the list", filtered >= 1 && filtered <= all, `${filtered} of ${all}`);
  await page.screenshot({ path: path.join(OUT, "history-2-search.png") });

  await search.fill("");
  await sleep(300);
  const first = page.locator("div[data-orb-hit] > div.no-scrollbar > button").first();
  const firstText = (await first.innerText()).replace(/\s+/g, " ").trim();
  await first.click();
  await sleep(500);
  const shown = (await page.locator("[data-orb-selectable]").first().innerText().catch(() => "")).trim();
  check("an older reply opens in the bubble", shown.length > 4, shown.slice(0, 80));
  await page.screenshot({ path: path.join(OUT, "history-3-opened.png") });

  const back = page.getByText("← Back to the latest reply");
  check("a way back to the latest reply exists", (await back.count()) === 1);
  if ((await back.count()) === 1) {
    await back.click();
    await sleep(400);
    const latest = (await page.locator("[data-orb-selectable]").first().innerText().catch(() => ""))
      .replace(/\s+/g, " ")
      .trim();
    const expected = reply.replace(/\s+/g, " ").trim();
    check("back returns to the latest reply", latest === expected, `${latest.slice(0, 60)} ≠ ${expected.slice(0, 60)}`);
  }
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed.`);
await browser.close().catch(() => {});
if (failed) process.exitCode = 1;
