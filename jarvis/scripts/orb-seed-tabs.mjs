// Opens a few demo tabs in the debuggable Chrome for trying the orb's
// live-browser features by hand: node scripts/orb-seed-tabs.cjs
import { chromium } from "playwright";

const port = process.env.JARVIS_CHROME_DEBUG_PORT || "9222";
const urls = [
  "http://127.0.0.1:3456/article",
  "http://127.0.0.1:3456/form",
  "https://en.wikipedia.org/wiki/Paris",
  "https://en.wikipedia.org/wiki/Tokyo",
];
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const ctx = browser.contexts()[0];
const pages = ctx.pages();
for (let i = 0; i < urls.length; i++) {
  if (i === 0 && pages[0]) {
    await pages[0].goto(urls[i], { waitUntil: "domcontentloaded" }).catch(() => {});
  } else {
    const p = await ctx.newPage();
    await p.goto(urls[i], { waitUntil: "domcontentloaded" }).catch(() => {});
  }
  console.log("tab", i + 1, urls[i]);
}
await browser.close();
