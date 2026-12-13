// Visual check of the phone's LIVE tab: one shot right after START, one after
// switching to SYS and coming back. Usage: node scripts/device-live-shot.mjs
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";

const ADB = "C:/android-sdk/platform-tools/adb.exe";
const SHOTS = "docs/phone";
const PIN = "2468";
mkdirSync(SHOTS, { recursive: true });

const adb = (...args) => execFileSync(ADB, args, { encoding: "utf8" }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

adb("shell", "svc", "power", "stayon", "true");
adb("shell", "input", "keyevent", "224");
try {
  adb("shell", "wm", "dismiss-keyguard");
} catch {}
adb("shell", "am", "start", "-n", "com.starkindustries.jarvis/.MainActivity");
await sleep(2500);

const pid = adb("shell", "pidof", "com.starkindustries.jarvis").split(/\s+/)[0];
try {
  adb("forward", "--remove-all");
} catch {}
adb("forward", "tcp:9222", `localabstract:webview_devtools_remote_${pid}`);

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const page = browser.contexts()[0].pages().find((p) => p.url().startsWith("http"));

// Unlock if the gate is up.
if (await page.evaluate(() => document.querySelector("#gate")?.classList.contains("on"))) {
  await page.click("#gate-btn");
  await sleep(2500);
  adb("shell", "input", "keyevent", "4");
  await page.waitForSelector("#pin", { state: "visible", timeout: 15000 });
  await page.fill("#pin", PIN);
  await page.press("#pin", "Enter");
  await sleep(3000);
}

// VIEW tab, make sure the stream runs.
const view = () => page.evaluate(() => document.querySelectorAll("#nav > *")[2].click());
const sys = () => page.evaluate(() => document.querySelectorAll("#nav > *")[3].click());
await view();
await sleep(800);
const before = await page.evaluate(() => ({
  tab: [...document.querySelectorAll("#nav > *")].findIndex((b) => b.classList.contains("on")),
  toggle: document.querySelector("#stream-toggle")?.textContent,
  tag: document.querySelector("#stream-tag")?.textContent,
  src: document.querySelector("#stream")?.getAttribute("src")?.slice(0, 80) || null,
  w: document.querySelector("#stream")?.naturalWidth,
  foot: document.querySelector("#foot")?.textContent?.slice(0, 60),
}));
console.log("before:", JSON.stringify(before));
if (before.toggle !== "STOP") await page.click("#stream-toggle");
await page
  .waitForFunction(() => document.querySelector("#stream")?.naturalWidth > 0, null, {
    timeout: 20000,
  })
  .catch(() => console.log("no frame yet"));
await sleep(1500);
await page.screenshot({ path: `${SHOTS}/live-1-first.png` });

await sys();
await sleep(2000);
await view();
await sleep(2500);
const state = await page.evaluate(() => ({
  w: document.querySelector("#stream").naturalWidth,
  tag: document.querySelector("#stream-tag").textContent,
}));
await page.screenshot({ path: `${SHOTS}/live-2-after-switch.png` });
console.log("after switch:", JSON.stringify(state));
await browser.close();
