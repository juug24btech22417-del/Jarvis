// End-to-end check of the phone remote: pairing, PIN gate, talk, touch, live
// screen, system readout, deck, and find-my-phone.
//
//   node scripts/e2e-phone-remote.mjs
//
// It starts its own broker on port 3398, so a running JARVIS instance does not
// interfere. Nothing here types into your real windows: the mouse endpoints are
// only exercised with zero-delta moves.

process.env.JARVIS_REMOTE_PORT = process.env.JARVIS_REMOTE_PORT || "3398";
process.env.JARVIS_NO_HANDOFF_WINDOW = "1";
const {randomUUID} = await import("node:crypto");
const {tmpdir} = await import("node:os");
const {join} = await import("node:path");
process.env.JARVIS_REMOTE_DEVICE_FILE = join(tmpdir(), "jarvis-test-"+randomUUID()+".json");
process.on("exit", () => fs.rmSync(process.env.JARVIS_REMOTE_DEVICE_FILE,{force:true}));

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
const pairUrl = new URL(broker.pairingUrl());
pairUrl.hostname = "127.0.0.1"; // secure context for the browser speech adapter
const previouslyPaired = new Set(broker.listDevices().map(device => device.id));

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

const shots = process.env.JARVIS_PHONE_SHOTS || "docs/phone";
const fs = await import("node:fs");
fs.mkdirSync(shots, { recursive: true });

try {
  /* ── pair + gate ─────────────────────────────────────────── */
  const res = await page.goto(pairUrl.href, { waitUntil: "networkidle" });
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
  await page.waitForFunction(() => document.querySelector("#link").textContent === "Connected", null, { timeout: 8000 });
  check("voice home ready", await page.isVisible("#mic"));
  const backdrop=()=>page.evaluate(()=>getComputedStyle(document.body,"::before").backgroundImage);
  const graphite=await backdrop();
  const headline=()=>page.locator("#voice-title").innerText();
  const firstHeadline=await headline();
  check("personal greeting spans two lines",firstHeadline.includes("Dhruv")&&firstHeadline.split("\n").length===2);
  await page.click("#menu");
  await page.click('[data-tab="touch"]');
  check("trackpad uses home graphite",await backdrop()===graphite);
  await page.click('[data-tab="talk"]');
  const greeting=await headline();
  check("returning home changes the greeting",greeting!==firstHeadline);
  const firstOrb = await page.locator("#orb").evaluate(canvas => canvas.toDataURL());
  await page.waitForFunction(first => document.querySelector("#orb").toDataURL() !== first, firstOrb, { timeout: 4000 });
  check("home orb animates", true);

  // Isolate recognition in the browser test. The installed APK uses Android.
  await page.evaluate(() => {
    window.SpeechRecognition = class {
      start() { window.testSpeech = this; this.onstart(); }
      abort() { this.onend(); }
    };
  });
  let commands = 0;
  page.on("request", req => { if (req.url().endsWith("/api/pc/command")) commands++; });
  await page.click("#mic");
  const mobileBeam = page.locator('#voice-beam [data-voice-type="mobile"][data-active]');
  await mobileBeam.waitFor({ timeout: 4000 });
  check("listening lights the phone beam", await mobileBeam.isVisible());
  await page.click("#voice-cancel");
  await mobileBeam.waitFor({ state: "detached", timeout: 4000 });
  check("cancelling stops the phone beam", await page.getAttribute("#voice-beam", "data-mode") === "idle");
  check("mic cancellation restores the current greeting",await headline()===greeting);
  await page.evaluate(() => window.testSpeech.onresult({ results: [[{ transcript: "CPU usage" }]] }));
  await page.click("#mic");
  await page.waitForSelector("body.recording");
  await page.evaluate(() => window.testSpeech.onresult({ results: [[{ transcript: "CPU usage" }]] }));
  await page.waitForFunction(() => document.querySelector(".msg.j .body")?.textContent.includes("CPU load:"), null, { timeout: 30000 });
  check("only the completed voice command auto-sends", commands === 1 && await page.locator(".msg.u").count() === 1);

  await page.fill("#say", "How much RAM am I using?");
  await page.click("#send");
  await page.waitForFunction(
    () => {
      const bodies = [...document.querySelectorAll(".msg.j .body")];
      const last = bodies[bodies.length - 1];
      return last && /RAM:/.test(last.textContent);
    },
    null, { timeout: 30000 }
  );
  const reply = await page.evaluate(() => {
    const bodies = [...document.querySelectorAll(".msg.j .body")];
    return bodies[bodies.length - 1].textContent;
  });
  check("system question answered with real RAM", /RAM: .*of/.test(reply), reply.slice(0, 80));
  await page.screenshot({ path: shots + "/02-talk.png" });

  /* ── touch ───────────────────────────────────────────────── */
  await page.click("#menu");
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
  check("live view includes mouse controls", await page.isVisible("#live-controls #pad"));
  check("live view uses home graphite",await backdrop()===graphite);
  await page.waitForFunction(() => {
    const img = document.querySelector("#stream");
    return img && img.complete && img.naturalWidth > 100;
  }, { timeout: 20000 });
  const frame = await page.evaluate(() => {
    const img = document.querySelector("#stream");
    return { w: img.naturalWidth, h: img.naturalHeight };
  });
  check("live screen frame arrives", frame.w > 100, frame.w + "x" + frame.h);
  await page.waitForFunction(src => document.querySelector("#stream").src !== src, await page.getAttribute("#stream", "src"), { timeout: 8000 });
  check("live screen advances beyond the first frame", true);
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
  check("system uses home graphite",await backdrop()===graphite);
  // A single measurement draws one dot at the right edge. Look for a
  // segment farther left, ignoring the faint horizontal grid lines.
  await page.waitForFunction(() => [...document.querySelectorAll("canvas.trend")].every(canvas => {
    const w = canvas.width - Math.ceil(9 * devicePixelRatio);
    const pixels = canvas.getContext("2d").getImageData(0, 0, w, canvas.height).data;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 160) return true;
    return false;
  }), null, { polling: 650, timeout: 30000 });
  check("all three graphs draw history beyond the current value", true);
  await page.screenshot({ path: shots + "/05-sys.png" });

  /* ── deck ────────────────────────────────────────────────── */
  await page.click('#nav button[data-tab="deck"]');
  await page.waitForFunction(() => document.querySelectorAll("#apps button").length > 0, { timeout: 10000 });
  const apps = await page.evaluate(() => document.querySelectorAll("#apps button").length);
  check("app launcher lists apps", apps >= 5, apps + " apps");
  check("More uses home graphite",await backdrop()===graphite);

  await page.click("#browse-files");
  const downloads = page.locator('[data-act="browse"]').filter({hasText:"Downloads"});
  await downloads.waitFor({timeout:10000});
  check("file explorer shows Downloads", await downloads.isVisible());
  check("Handoff uses home graphite",await page.locator("#surface").evaluate(el=>getComputedStyle(el).backgroundImage)===graphite);
  await downloads.click();
  await page.locator("#pane p").filter({hasText:"Downloads"}).first().waitFor();
  check("Downloads opens in the explorer", await page.locator("#find").isVisible());
  await page.click('[data-act="close"]');
  await page.waitForFunction(
    () => document.querySelectorAll("#files .file").length > 0 || /NO FILES/.test(document.querySelector("#files").textContent),
    { timeout: 10000 }
  );
  const files = await page.evaluate(() => document.querySelector("#files").textContent.trim().slice(0, 40));
  check("file list answers", files.length > 0);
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

  // Exercise the launcher sheet with a simulated Android recognizer and
  // isolated network. Power requests must never reach the actual computer.
  const sheet = await browser.newPage({ viewport: { width: 390, height: 850 } });
  sheet.on("pageerror", error => consoleErrors.push(error.message));
  sheet.setDefaultTimeout(5000);
  const sent = [];
  await sheet.route("**/*", route => {
    const path = new URL(route.request().url()).pathname;
    if (["/widget.html", "/native.js", "/widget.js", "/orb.js", "/beam.js"].includes(path))
      return route.fulfill({ path: "phone-app" + path });
    sent.push(path);
    return route.fulfill({ json: { success: true, power: "restart" } });
  });
  await sheet.addInitScript(() => {
    window.speechEvents = {};
    localStorage.setItem("jarvis.token", "test");
    localStorage.setItem("jarvis.base", location.origin);
    window.Capacitor = { isNativePlatform: () => true, Plugins: {
      JarvisNative: {
        locateLaptop: async ({base}) => ({base}),
        session: async () => ({ ok: location.hash !== "#locked" }),
        authenticate: async () => ({ ok: false }),
        dismissWidget: () => { window.dismissed = true; },
      },
      JarvisVoice: {
        addListener(name, cb) { window.speechEvents[name] = cb; }, stop() {},
        listen: () => new Promise(resolve => {
          window.speechEvents.progress({ state: "listening" });
          window.say = text => resolve({ text });
        }),
      },
    } };
  });
  const widget = "http://localhost/widget.html";
  await sheet.goto(widget + "?cold#locked");
  await sheet.getByText("Jarvis is locked").waitFor();
  check("locked widget waits before listening", await sheet.evaluate(() => !window.say));
  await sheet.goto(widget);
  await sheet.waitForFunction(() => !!window.say);
  await sheet.click("#close");
  await sheet.evaluate(() => window.say("ignored"));
  check("cancelled widget ignores late speech", await sheet.evaluate(() => window.dismissed) && !sent.length);
  await sheet.reload();
  await sheet.waitForFunction(() => !!window.say);
  await sheet.waitForSelector('[data-voice-beam][data-active]');
  await sheet.evaluate(() => {
    window.levelTimer = setInterval(() => window.speechEvents.level({ level: .7 }), 65);
  });
  await sheet.waitForFunction(() => {
    const beam = document.querySelector("[data-voice-beam]");
    return parseFloat(beam.style.getPropertyValue("--vb-level-" + beam.dataset.voiceBeam)) > .4;
  });
  check("widget glow responds to speech levels", true);
  await sheet.evaluate(() => {
    clearInterval(window.levelTimer);
    window.speechEvents.progress({ state: "processing" });
  });
  await sheet.waitForFunction(() => {
    const beam = document.querySelector("[data-voice-beam]");
    return Math.abs(parseFloat(beam.style.getPropertyValue("--vb-cx-" + beam.dataset.voiceBeam))) > 20;
  });
  check("beam travels during transcription", true);
  await sheet.evaluate(() => window.say("restart the laptop"));
  await sheet.getByRole("button", { name: "Restart" }).waitFor();
  check("widget sends once and asks before power action", sent.join() === "/api/pc/command");
  check("widget glow stops on confirmation", await sheet.getAttribute("#voice-beam", "data-mode") === "idle");
  await sheet.click("#close");
  check("closing leaves power action unconfirmed", sent.length === 1);
  await sheet.close();

  /* ── no console errors ───────────────────────────────────── */
  check("no console errors", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
} catch (e) {
  check("run finished without throwing", false, String(e && e.message ? e.message : e));
} finally {
  await browser.close();
  for (const device of broker.listDevices()) {
    if (!previouslyPaired.has(device.id) && device.address === "127.0.0.1") broker.revokeDevice(device.id);
  }
}

const failed = results.filter((r) => !r.ok);
console.log("\n" + (results.length - failed.length) + "/" + results.length + " checks passed");
console.log("screenshots:", shots);
process.exit(failed.length ? 1 : 0);
