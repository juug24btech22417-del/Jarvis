// End-to-end test of the installed APK on a USB-connected phone.
// Drives the real WebView through Chrome DevTools, so every tap is exact.
// Usage: node scripts/device-e2e.mjs
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";

const ADB = "C:/android-sdk/platform-tools/adb.exe";
const SHOTS = "docs/phone";
const PIN = "2468";
const LAN = "172.16.0.80";
mkdirSync(SHOTS, { recursive: true });

const adb = (...args) => execFileSync(ADB, args, { encoding: "utf8" }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

// 0. Keep the phone awake: a sleeping screen stops the WebView rendering and
// every screenshot then hangs.
adb("shell", "svc", "power", "stayon", "true");
adb("shell", "input", "keyevent", "224");
try {
  adb("shell", "wm", "dismiss-keyguard");
} catch {}
adb("shell", "am", "start", "-n", "com.starkindustries.jarvis/.MainActivity");
await sleep(2500);

// 1. Find the WebView devtools socket and forward it.
const pid = adb("shell", "pidof", "com.starkindustries.jarvis").split(/\s+/)[0];
const unix = adb("shell", "cat /proc/net/unix");
const sockets = [...unix.matchAll(/webview_devtools_remote_\d+/g)].map((m) => m[0]);
const socket = pid && sockets.includes(`webview_devtools_remote_${pid}`)
  ? `webview_devtools_remote_${pid}`
  : sockets.sort().pop();
if (!socket) {
  console.log("FAIL  no WebView devtools socket — is the app running?");
  process.exit(1);
}
try {
  adb("forward", "--remove-all");
} catch {}
adb("forward", "tcp:9222", `localabstract:${socket}`);
console.log("socket:", socket, "pid:", pid);

let browser;
for (let i = 0; i < 10 && !browser; i++) {
  try {
    browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
  } catch (e) {
    await sleep(1500);
  }
}
if (!browser) {
  console.log("FAIL  could not attach to the WebView");
  process.exit(1);
}
const ctx = browser.contexts()[0];
const page = ctx.pages().find((p) => p.url().startsWith("http")) || ctx.pages()[0];
console.log("page:", page.url());

const errors = [];
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
page.on("pageerror", (e) => errors.push(String(e)));

const shot = async (name) => {
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

// 2. Pair if this install has no laptop yet, then lock and unlock.
const alreadyPaired = await page.evaluate(() => localStorage.getItem("jarvis.base"));
if (!alreadyPaired) {
  const code = await fetch("http://127.0.0.1:3000/api/remote/status")
    .then((r) => r.json())
    .then((d) => String(d.url).split("/").pop());
  await page.waitForSelector("#pairhost", { state: "visible", timeout: 15000 });
  await page.fill("#pairhost", LAN);
  await page.fill("#paircode", code);
  await page.press("#paircode", "Enter");
  await page.waitForFunction(() => document.querySelector("#link")?.textContent?.includes("OK"), null, {
    timeout: 25000,
  });
  check("pair from phone", true, `code ${code}`);
}

await page.setDefaultTimeout(20000);
await page.evaluate(() => localStorage.removeItem("jarvis.pin"));
const gateOn = await page.evaluate(() => document.querySelector("#gate")?.classList.contains("on"));
if (!gateOn) {
  await page.click("#btn-lock");
  await sleep(1200);
}
await shot("e2e-01-gate");
await page.click("#gate-btn");
await sleep(2500);
// The lock circle starts the native fingerprint sheet. Dismiss it so the
// PIN form shows, which is what this test can type into.
adb("shell", "input", "keyevent", "4");
await page.waitForSelector("#pin", { state: "visible", timeout: 15000 });
await page.fill("#pin", PIN);
await page.press("#pin", "Enter");
await page.waitForFunction(() => document.querySelector("#link")?.textContent?.includes("OK"), null, {
  timeout: 25000,
});
check("unlock with PIN", true);
check("link to laptop", true, await page.textContent("#foot"));

// 3. TALK — a real question, answered by the laptop.
await page.evaluate(() => document.querySelectorAll("#nav > *")[0].click());
await sleep(600);
await page.fill("#say", "How much RAM am I using?");
await page.press("#say", "Enter");
await page.waitForFunction(
  () => {
    const msgs = [...document.querySelectorAll("#log .msg")];
    const last = msgs[msgs.length - 1];
    return msgs.length >= 2 && last && !last.textContent.includes("…");
  },
  null,
  { timeout: 120000 },
);
await sleep(1000);
const reply = await page.evaluate(() => {
  const msgs = [...document.querySelectorAll("#log .msg")];
  return msgs[msgs.length - 1]?.textContent?.trim() || "";
});
check("talk reply", /\d/.test(reply), reply.slice(0, 90));
await shot("e2e-02-talk");

// 4. TOUCH — trackpad click reaches the laptop.
await page.evaluate(() => document.querySelectorAll("#nav > *")[1].click());
await sleep(800);
const pad = await page.locator("#pad").boundingBox();
await page.mouse.click(pad.x + pad.width / 2, pad.y + pad.height / 2);
await sleep(800);
check("trackpad visible", !!pad);
await shot("e2e-03-touch");

// 5. VIEW — live screen stream.
await page.evaluate(() => document.querySelectorAll("#nav > *")[2].click());
await sleep(600);
// The stream may still be running from a previous run — only press START.
const alreadyOn = await page.evaluate(
  () => document.querySelector("#stream-toggle")?.textContent === "STOP",
);
if (!alreadyOn) await page.click("#stream-toggle");
await page
  .waitForFunction(() => document.querySelector("#stream")?.naturalWidth > 0, null, { timeout: 25000 })
  .catch(() => {});
const stream = await page.evaluate(() => {
  const img = document.querySelector("#stream");
  return { w: img.naturalWidth, h: img.naturalHeight, tag: document.querySelector("#stream-tag")?.textContent };
});
check("live screen frame", stream.w > 0, `${stream.w}x${stream.h} ${stream.tag}`);
await shot("e2e-04-view");

// The screen must come back after a trip to another tab.
await page.evaluate(() => document.querySelectorAll("#nav > *")[3].click());
await sleep(1500);
await page.evaluate(() => document.querySelectorAll("#nav > *")[2].click());
await page
  .waitForFunction(() => document.querySelector("#stream")?.naturalWidth > 0, null, { timeout: 20000 })
  .catch(() => {});
const back = await page.evaluate(() => {
  const img = document.querySelector("#stream");
  return { w: img.naturalWidth, tag: document.querySelector("#stream-tag")?.textContent };
});
const src1 = await page.getAttribute("#stream", "src");
await sleep(1200);
const src2 = await page.getAttribute("#stream", "src");
check(
  "screen returns after tab switch",
  back.w > 0 && back.tag === "LIVE" && src1 !== src2,
  `${back.w} ${back.tag} frames advancing: ${src1 !== src2}`,
);

// 6. SYS — real numbers from the laptop.
await page.evaluate(() => document.querySelectorAll("#nav > *")[3].click());
await page
  .waitForFunction(() => /\d/.test(document.querySelector("#m-cpu")?.textContent || ""), null, {
    timeout: 20000,
  })
  .catch(() => {});
await sleep(500);
const sys = await page.evaluate(() => ({
  cpu: document.querySelector("#m-cpu")?.textContent,
  ram: document.querySelector("#m-ram")?.textContent,
  disk: document.querySelector("#m-disk")?.textContent,
  batt: document.querySelector("#m-batt")?.textContent,
}));
check("system numbers", /\d/.test(sys.cpu || "") && /\d/.test(sys.ram || ""), JSON.stringify(sys));
await shot("e2e-05-sys");

// 7. DECK — settings, tasks, files.
await page.evaluate(() => document.querySelectorAll("#nav > *")[4].click());
await sleep(1500);
const deck = await page.evaluate(() => ({
  tasks: document.querySelectorAll("#tasks > *").length,
  files: document.querySelectorAll("#files > *").length,
  apps: document.querySelectorAll("#apps > *").length,
}));
check("deck lists load", deck.tasks + deck.files + deck.apps > 0, JSON.stringify(deck));
await shot("e2e-06-deck");

check("no console errors", errors.length === 0, errors.slice(0, 2).join(" | "));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);
