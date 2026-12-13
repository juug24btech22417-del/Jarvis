// Checks that the phone says what is wrong when the laptop is unreachable.
// Points the app at an address outside its network, reloads, reads the banner,
// then puts the real address back. Usage: node scripts/device-alert-test.mjs
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";

const ADB = "C:/android-sdk/platform-tools/adb.exe";
const adb = (...args) => execFileSync(ADB, args, { encoding: "utf8" }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

adb("shell", "svc", "power", "stayon", "true");
adb("shell", "am", "start", "-n", "com.starkindustries.jarvis/.MainActivity");
await sleep(2000);

const pid = adb("shell", "pidof", "com.starkindustries.jarvis").split(/\s+/)[0];
try {
  adb("forward", "--remove-all");
} catch {}
adb("forward", "tcp:9222", `localabstract:webview_devtools_remote_${pid}`);

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const page = browser.contexts()[0].pages().find((p) => p.url().startsWith("http"));

async function unlock() {
  for (let i = 0; i < 2; i++) {
    const on = await page.evaluate(() => document.querySelector("#gate")?.classList.contains("on"));
    if (!on) return;
    await page.click("#gate-btn").catch(() => {});
    await sleep(2500);
    adb("shell", "input", "keyevent", "4");
    const pin = await page
      .waitForSelector("#pin", { state: "visible", timeout: 8000 })
      .catch(() => null);
    if (!pin) continue;
    await page.fill("#pin", "2468");
    await page.press("#pin", "Enter");
    await sleep(2500);
  }
}

const real = await page.evaluate(() => localStorage.getItem("jarvis.base"));
if (!real) {
  console.log("FAIL  the app has no laptop saved yet — pair it first");
  process.exit(1);
}
await unlock();

let ok = false;
try {
  await page.evaluate(() => localStorage.setItem("jarvis.base", "http://10.9.9.9:3311"));
  await page.reload();
  await sleep(2500);
  await unlock();
  await sleep(9000);
  const seen = await page.evaluate(() => ({
    gate: document.querySelector("#gate")?.classList.contains("on"),
    on: document.querySelector("#alert")?.classList.contains("on"),
    title: document.querySelector("#alert-title")?.textContent,
    detail: document.querySelector("#alert-detail")?.textContent,
    link: document.querySelector("#link")?.textContent,
  }));
  ok = !!seen.on && String(seen.title).includes("NO ANSWER");
  console.log(ok ? "PASS" : "FAIL", "banner shown —", JSON.stringify(seen));
  await page.screenshot({ path: "docs/phone/alert-no-laptop.png" });
} finally {
  await page.evaluate((base) => localStorage.setItem("jarvis.base", base), real);
  await page.reload();
  await sleep(2500);
  await unlock();
  await sleep(6000);
  const back = await page.evaluate(() => ({
    on: document.querySelector("#alert")?.classList.contains("on"),
    link: document.querySelector("#link")?.textContent,
  }));
  console.log(!back.on && String(back.link).includes("OK") ? "PASS" : "FAIL", "banner cleared after recovery —", JSON.stringify(back));
  await browser.close();
}
if (!ok) process.exitCode = 1;
