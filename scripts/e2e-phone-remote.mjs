// End-to-end check of the phone remote: pairing, PIN gate, talk, touch, live
// screen, system readout, deck, and find-my-phone.
//
//   node scripts/e2e-phone-remote.mjs
//
// It starts its own broker on port 3398, so a running JARVIS instance does not
// interfere. Nothing here types into your real windows: the mouse endpoints are
// only exercised with zero-delta moves.

process.env.JARVIS_REMOTE_PORT = process.env.JARVIS_REMOTE_PORT || "3398";

const PORT = process.env.JARVIS_REMOTE_PORT;
const { chromium, devices } = await import("playwright");
const broker = await import("../src/lib/os/remoteBroker.cjs").then((m) => m.default || m);

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? "PASS  " : "FAIL  ") + name + (detail ? "  — " + detail : ""));
}

const started = await broker.startBroker();
if (!started) {
  console.error("broker did not start on " + PORT);
  process.exit(1);
}
const base = `http://${started.ip}:${PORT}`;
const pairUrl = broker.pairingUrl().replace(/:\d+\//, ":" + PORT + "/");

const browser = await chromium.launch();
const context = await browser.newContext({
  ...devices["Pixel 7"],
  viewport: { width: 412, height: 900 },
});
const page = await context.newPage();
const consoleErrors = [];
page.on("console", (m) => {
  if (m.type() === "error") consoleErrors.push(m.text());
});
page.on("pageerror", (e) => consoleErrors.push("pageerror: " + e.message));

const shots = "docs/phone";
const fs = await import("node:fs");
fs.mkdirSync(shots, { recursive: true });

try {
  /* ── pair + gate ─────────────────────────────────────────── */
  const res = await page.goto(pairUrl, { waitUntil: "networkidle" });
  check("pairing redirect reaches the app", res.ok() && page.url().endsWith("/remote"), page.url());

  await page.waitForSelector("#gate.on", { timeout: 5000 });
  check("unlock gate is shown on first open", true);
  await page.screenshot({ path: shots + "/01-gate.png" });

  await page.click("#gate-btn");
  await page.waitForSelector("#gate-pin:not([hidden])", { timeout: 3000 });
  await page.fill("#pin", "2468");
  await page.press("#pin", "Enter");
  await page.waitForFunction(() => !document.querySelector("#gate").classList.contains("on"), null, { timeout: 5000 });
  check("PIN unlocks the app", true);

  /* ── talk ────────────────────────────────────────────────── */
  await page.waitForSelector(".msg.j .body", { timeout: 8000 });
  check("talk view greets the Boss", true);

  await page.fill("#say", "How much RAM am I using?");
  await page.click("#send");
  await page.waitForFunction(
    () => {
      const bodies = [...document.querySelectorAll(".msg.j .body")];
      const last = bodies[bodies.length - 1];
      return last && /RAM:/.test(last.textContent);
    },
    { timeout: 30000 }
  );
  const reply = await page.evaluate(() => {
    const bodies = [...document.querySelectorAll(".msg.j .body")];
    return bodies[bodies.length - 1].textContent;
  });
  check("system question answered with real RAM", /RAM: .*of/.test(reply), reply.slice(0, 80));
  await page.screenshot({ path: shots + "/02-talk.png" });

  /* ── touch ───────────────────────────────────────────────── */
  await page.click('#nav button[data-tab="touch"]');
  await page.waitForSelector('.view[data-view="touch"].on');
  check("trackpad is on screen", await page.isVisible("#pad"));

  const move = await page.evaluate(() =>
    fetch("/api/mouse/move", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dx: 0, dy: 0 }),
    }).then((r) => r.json())
  );
  check("cursor endpoint answers", move && move.success === true);
  await page.screenshot({ path: shots + "/03-touch.png" });

  /* ── live screen ─────────────────────────────────────────── */
  await page.click('#nav button[data-tab="view"]');
  await page.click("#stream-toggle");
  await page.waitForFunction(() => {
    const img = document.querySelector("#stream");
    return img && img.complete && img.naturalWidth > 100;
  }, { timeout: 20000 });
  const frame = await page.evaluate(() => {
    const img = document.querySelector("#stream");
    return { w: img.naturalWidth, h: img.naturalHeight };
  });
  check("live screen frame arrives", frame.w > 100, frame.w + "x" + frame.h);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: shots + "/04-view.png" });
  await page.click("#stream-toggle");

  /* ── system ──────────────────────────────────────────────── */
  await page.click('#nav button[data-tab="sys"]');
  await page.waitForFunction(() => /%/.test(document.querySelector("#m-cpu").textContent), { timeout: 15000 });
  const sys = await page.evaluate(() => ({
    cpu: document.querySelector("#m-cpu").textContent,
    ram: document.querySelector("#m-ram").textContent,
    disk: document.querySelector("#m-disk").textContent,
    procs: document.querySelectorAll("#procs .proc").length,
  }));
  check("system panel shows live numbers", sys.cpu.includes("%") && sys.procs > 0, JSON.stringify(sys));
  await page.screenshot({ path: shots + "/05-sys.png" });

  /* ── deck ────────────────────────────────────────────────── */
  await page.click('#nav button[data-tab="deck"]');
  await page.waitForFunction(() => document.querySelectorAll("#apps button").length > 0, { timeout: 10000 });
  const apps = await page.evaluate(() => document.querySelectorAll("#apps button").length);
  check("app launcher lists apps", apps >= 5, apps + " apps");

  await page.click("#pdf");
  await page.waitForFunction(
    () => document.querySelectorAll("#files .file").length > 0 || /NO FILES/.test(document.querySelector("#files").textContent),
    { timeout: 10000 }
  );
  const files = await page.evaluate(() => document.querySelector("#files").textContent.trim().slice(0, 40));
  check("file list answers", files.length > 0, files);
  await page.screenshot({ path: shots + "/06-deck.png", fullPage: true });

  /* ── find my phone ───────────────────────────────────────── */
  // Pairing lives in the page cookie, so the ping must come from the page.
  const pinged = await page.evaluate(() => fetch("/api/ping", { method: "POST" }).then((r) => r.json()));
  check("laptop ping accepted", pinged && pinged.success === true, JSON.stringify(pinged).slice(0, 60));
  await page.waitForSelector("#ping.on", { timeout: 6000 });
  check("laptop ping rings the phone", true);
  await page.screenshot({ path: shots + "/07-ping.png" });
  await page.click("#ping-stop");
  await page.waitForFunction(() => !document.querySelector("#ping").classList.contains("on"), null, { timeout: 5000 });
  const afterAck = await page.evaluate(() => fetch("/api/ping").then((r) => r.json()));
  check("stop alert clears the ping", afterAck.ringing === false, JSON.stringify(afterAck));

  /* ── no console errors ───────────────────────────────────── */
  check("no console errors", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
} catch (e) {
  check("run finished without throwing", false, String(e && e.message ? e.message : e));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log("\n" + (results.length - failed.length) + "/" + results.length + " checks passed");
console.log("screenshots:", shots);
process.exit(failed.length ? 1 : 0);
