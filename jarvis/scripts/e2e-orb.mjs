/**
 * End-to-end check for the desktop orb.
 *
 * Drives the REAL Electron window over the Chrome DevTools Protocol (the shell
 * exposes one when JARVIS_ORB_DEBUG=1) and asserts the things that can silently
 * break: transparency, the mounted-but-hidden CommandBar, a live animation
 * loop, the orb's state machine, and an actual answer coming back from a real
 * instruction typed into the orb.
 *
 *   npm run orb:debug      (in one terminal)
 *   node scripts/e2e-orb.mjs
 */

import { chromium } from "playwright";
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
const page =
  context.pages().find((p) => p.url().includes("/orb")) ?? context.pages()[0];
if (!page) throw new Error("the orb window has no page");

// globals.css still @imports Google Fonts, which this app's CSP blocks in the
// Electron renderer. That is pre-existing and app-wide (the main window has the
// same line); it is not an orb fault, so it is excluded — everything else is
// expected to be silent.
const KNOWN_NOISE = /fonts\.googleapis\.com/;
const consoleErrors = [];
page.on("console", (m) => {
  if (m.type() !== "error" || KNOWN_NOISE.test(m.text())) return;
  // Keep where it came from: a bare "Event" message is impossible to act on.
  let where = "";
  try {
    const loc = m.location();
    if (loc?.url) where = ` @ ${loc.url}:${loc.lineNumber}`;
  } catch {}
  consoleErrors.push(`${m.text()}${where}`);
});
page.on("pageerror", (e) => consoleErrors.push(String(e?.stack ?? e)));

await page.waitForSelector("main.orb-surface", { timeout: 45_000 });
await sleep(1200);

// ── 1. Transparent window ────────────────────────────────────────────────
const bg = await page.evaluate(() => ({
  body: getComputedStyle(document.body).backgroundColor,
  html: getComputedStyle(document.documentElement).backgroundColor,
}));
const transparent = (c) => c === "rgba(0, 0, 0, 0)" || c === "transparent";
check("body paints nothing (window is see-through)", transparent(bg.body), bg.body);
check("html paints nothing", transparent(bg.html), bg.html);

// ── 2. The real assistant is mounted, just not painted ───────────────────
const hiddenBar = await page.evaluate(() => {
  const hosts = [...document.querySelectorAll("div[aria-hidden].hidden")];
  const bar = hosts.find((h) => h.querySelector("input"));
  if (!bar) return { present: false };
  return {
    present: true,
    display: getComputedStyle(bar).display,
    inputs: bar.querySelectorAll("input").length,
  };
});
check("CommandBar is mounted (real pipeline, not a copy)", hiddenBar.present, JSON.stringify(hiddenBar));
check("CommandBar is not painted", hiddenBar.display === "none", hiddenBar.display);

// ── 3. The orb art ───────────────────────────────────────────────────────
const surface=page.locator(".island-glass canvas");
await surface.waitFor({state:"visible"});
await page.locator('.jarvis-island:not([data-orb-state="booting"])').waitFor();
const art=await surface.evaluate(canvas=>{
  const rgba=canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;
  let light=0,dark=0;
  for(let i=0;i<rgba.length;i+=4){
    if(rgba[i+3]<200)continue;
    if(rgba[i]>210)light++;
    if(rgba[i]<60)dark++;
  }
  return {light,dark,transparent:rgba[3]===0};
});
check("the lens has bright reflections, a dark center and transparent corners",art.light>80&&art.dark>5000&&art.transparent,JSON.stringify(art));
const idle=page.locator(".jarvis-island");
if(await idle.getAttribute("data-wide")==="false"){
  check("collapsed orb hides captions",await idle.locator(".island-readout").getAttribute("aria-hidden")==="true");
}

const fps = await page.evaluate(
  () =>
    new Promise((resolve) => {
      const deltas = [];
      let last = performance.now();
      const t0 = last;
      const tick = (t) => {
        deltas.push(t - last);
        last = t;
        if (t - t0 < 2000) requestAnimationFrame(tick);
        else {
          const avg = (t - t0) / deltas.length;
          resolve({
            frames: deltas.length,
            fps: Math.round(1000 / avg),
            worst: Math.round(Math.max(...deltas)),
          });
        }
      };
      requestAnimationFrame(tick);
    })
);
check("animation loop is smooth", fps.fps >= 45, JSON.stringify(fps));

// ── 5. Motion is happening (the orb is not a static image) ───────────────
const moved=await surface.evaluate(async c=>{
  const first=c.toDataURL();
  await new Promise(resolve=>setTimeout(resolve,400));
  return first!==c.toDataURL();
});
check("glass reflections move unless reduced motion is enabled",moved||await page.evaluate(()=>matchMedia("(prefers-reduced-motion:reduce)").matches));

await page.screenshot({ path: path.join(OUT, "01-idle.png"), omitBackground: true });

// ── 6. Click the orb → the input opens ───────────────────────────────────
await idle.hover();
await page.getByRole("button",{name:"Universal Keyboard"}).waitFor({timeout:4000});
check("hover opens the device controls",await page.getByRole("button",{name:"Spatial Drop"}).isVisible());
await page.getByRole("button",{name:"Media controls"}).click();
check("media controls open",await page.getByRole("button",{name:"Play or pause"}).isVisible());
await surface.click();
await page.mouse.move(4,240);

const input = page.locator("main.orb-surface form input");
await input.waitFor({ state: "visible", timeout: 5000 });
check("clicking the orb opens the command input", await input.isVisible());
await page.screenshot({ path: path.join(OUT, "02-input.png"), omitBackground: true });

// ── 7. A real instruction actually runs ──────────────────────────────────
await input.fill("what time is it");
await input.press("Enter");

// The orb should leave standby immediately — that is the reaction.
const reacted=await page.waitForFunction(()=>{
  const node=document.querySelector(".jarvis-island");
  return node?.dataset.wide==="true"&&["thinking","speaking","listening"].includes(node.dataset.orbState)
    &&node.querySelector(".island-wave")!==null;
},null,{timeout:8000}).then(()=>true).catch(()=>false);
check("a voice or thinking state expands the orb and shows the waveform",reacted);

await page.screenshot({ path: path.join(OUT, "03-thinking.png"), omitBackground: true });

// …and an answer comes back through the same pipeline as the main app.
const answered = await page
  .waitForFunction(
    () => {
      const panel = document.querySelector("main.orb-surface .orb-panel");
      const text = panel?.textContent ?? "";
      return /(\d{1,2}:\d{2})|time is|Boss/i.test(text) && !/thinking/i.test(text);
    },
    null,
    { timeout: 60_000 }
  )
  .then(() => true)
  .catch(() => false);
const answerText = await page.evaluate(
  () => document.querySelector("main.orb-surface .orb-panel")?.textContent ?? ""
);
check("an answer streams back into the orb", answered, JSON.stringify(answerText.slice(0, 160)));
await page.screenshot({ path: path.join(OUT, "04-answer.png"), omitBackground: true });

// ── 8. Nothing blew up ───────────────────────────────────────────────────
check("no console errors in the orb window", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));

await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed — screenshots in ${OUT}`);
process.exit(failed.length === 0 ? 0 : 1);
