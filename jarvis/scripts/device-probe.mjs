// Print what the phone app currently shows, for quick debugging.
import { chromium } from "playwright";
import { execFileSync } from "node:child_process";

const ADB = "C:/android-sdk/platform-tools/adb.exe";
const adb = (...a) => execFileSync(ADB, a, { encoding: "utf8" }).trim();
const pid = adb("shell", "pidof", "com.starkindustries.jarvis").split(/\s+/)[0];
try { adb("forward", "--remove-all"); } catch {}
adb("forward", "tcp:9222", `localabstract:webview_devtools_remote_${pid}`);
const browser = await chromium.connectOverCDP("http://127.0.0.1:9222");
const page = browser.contexts()[0].pages().find((p) => p.url().startsWith("http"));
const state = await page.evaluate(() => {
  const vis = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return "missing";
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return `${cs.display}/${cs.visibility} ${Math.round(r.width)}x${Math.round(r.height)}`;
  };
  return {
    url: location.href,
    gate: document.querySelector("#gate")?.className,
    link: document.querySelector("#link")?.textContent,
    activeView: [...document.querySelectorAll("#views > *")].findIndex((v) => v.classList.contains("on")),
    views: [...document.querySelectorAll("#views > *")].map((v) => v.id || v.className),
    say: vis("#say"),
    log: document.querySelectorAll("#log .msg").length,
    inner: `${innerWidth}x${innerHeight}`,
  };
});
console.log(JSON.stringify(state, null, 2));
await browser.close();
