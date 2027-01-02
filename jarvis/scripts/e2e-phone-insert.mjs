// End-to-end check for phone → laptop cursor typing (feature 22) and the
// cross-device clipboard bridge (feature 20).
//
// Needs: Jarvis dev server (:3000) and debug Chrome (:9222) with the orb
// fixture /form page open (the same setup as e2e-orb-browser.mjs).
// It starts its own broker on :3399 with an isolated device list.
//
//   node scripts/e2e-phone-insert.mjs
process.env.JARVIS_REMOTE_PORT = process.env.JARVIS_REMOTE_PORT || "3399";
process.env.JARVIS_NO_HANDOFF_WINDOW = "1";
import { randomUUID, createHash, generateKeyPairSync, diffieHellman, createDecipheriv, createPublicKey } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
process.env.JARVIS_REMOTE_DEVICE_FILE = join(tmpdir(), "jarvis-phone-insert-" + randomUUID() + ".json");
const PORT = process.env.JARVIS_REMOTE_PORT;
const BROKER = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { chromium, devices } = await import("playwright");
const fs = await import("node:fs");
process.on("exit", () => fs.rmSync(process.env.JARVIS_REMOTE_DEVICE_FILE, { force: true }));
process.on("uncaughtException", (e) => { console.error(e); process.exit(1); });
process.on("unhandledRejection", (e) => { console.error(e); process.exit(1); });

const broker = await import("../src/lib/os/remoteBroker.cjs").then((m) => m.default || m);
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log((ok ? "PASS  " : "FAIL  ") + name + (detail ? "  — " + String(detail).slice(0, 180) : ""));
};
const waitUntil = async (fn, timeout = 12_000, step = 160) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(step);
  }
  return false;
};

const started = await broker.startBroker();
if (!started) { console.error("broker did not start on " + PORT); process.exit(1); }
const previouslyPaired = new Set(broker.listDevices().map((d) => d.id));

const chrome = await chromium.connectOverCDP("http://127.0.0.1:9222");
const cctx = chrome.contexts()[0];
const chromePage = cctx.pages().find((p) => p.url().includes("/form")) || cctx.pages()[0];
await chromePage.bringToFront();
// Bring a window to the foreground through the same win-helper the app uses.
const focusProcessWindow = async (getExpr) => {
  const info = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", getExpr], {
    windowsHide: true,
    timeout: 8000,
    encoding: "utf8",
  }).trim();
  const [wpid, hwnd] = info.split(/\s+/).map(Number);
  if (!wpid || !hwnd) throw new Error("window not found");
  const epochFile = join(tmpdir(), "jarvis-synapse-stop.flag.epoch");
  const epoch = fs.existsSync(epochFile) ? fs.readFileSync(epochFile, "utf8").trim() : "";
  const helper = spawn("powershell", ["-Sta", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "scripts/win-helper.ps1"], { windowsHide: true });
  const rl = createInterface({ input: helper.stdout });
  let hseq = 0;
  const hpending = new Map();
  let hready;
  const readyPromise = new Promise((r) => (hready = r));
  rl.on("line", (line) => {
    try {
      const m = JSON.parse(line);
      if (m.ready) { hready(); return; }
      if (m.id && hpending.has(m.id)) { hpending.get(m.id)(m); hpending.delete(m.id); }
    } catch {}
  });
  const hreq = (op, params = {}, ms = 10000) => new Promise((resolve) => {
    const id = "h" + ++hseq;
    hpending.set(id, resolve);
    helper.stdin.write(JSON.stringify({ id, op, ...params }) + "\n");
    setTimeout(() => { if (hpending.has(id)) { hpending.delete(id); resolve({ timeout: true }); } }, ms);
  });
  await readyPromise;
  const res = await hreq("focus_window", { hwnd, pid: wpid, epoch, deadline: Date.now() + 120000 });
  helper.stdin.write(JSON.stringify({ id: "quit", op: "quit" }) + "\n");
  helper.kill();
  return res;
};
await focusProcessWindow("Get-Process chrome | Where-Object {$_.MainWindowTitle -like '*Coffee Desk*'} | Select-Object -First 1 | ForEach-Object { \"$($_.Id) $($_.MainWindowHandle)\" }");
await sleep(600);
await chromePage.evaluate(() => {
  const ta = document.getElementById("message");
  ta.focus();
  ta.value = "";
  ta.setSelectionRange(0, 0);
});
const fieldValue = () => chromePage.evaluate(() => document.getElementById("message").value).catch(() => "");
const laptopClip = () =>
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"], {
    windowsHide: true,
    timeout: 8000,
    encoding: "utf8",
  }).trim();
const setLaptopClip = (value) =>
  execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", `Set-Clipboard -Value '${value.replace(/'/g, "''")}'`],
    { windowsHide: true, timeout: 8000 }
  );
const CLIP_SENTINEL = "E2E-CLIPBOARD-SENTINEL-keep-me";
setLaptopClip(CLIP_SENTINEL);

const browser = await chromium.launch();
const context = await browser.newContext({ ...devices["Pixel 7"], viewport: { width: 412, height: 900 } });
const page = await context.newPage();
const consoleErrors = [];
page.on("pageerror", (e) => consoleErrors.push(String(e.message || e)));
try {
  const pairUrl = new URL(broker.pairingUrl());
  pairUrl.hostname = "127.0.0.1";
  await page.goto(pairUrl.href, { waitUntil: "networkidle" });
  await page.waitForSelector("#gate.on", { timeout: 5000 });
  await page.click("#gate-btn");
  await page.waitForSelector("#gate-pin:not([hidden])", { timeout: 3000 });
  await page.fill("#pin", "2468");
  await page.press("#pin", "Enter");
  await page.waitForFunction(() => !document.querySelector("#gate").classList.contains("on"), null, { timeout: 5000 });
  await page.waitForFunction(() => document.querySelector("#link").textContent === "Connected", null, { timeout: 8000 });

  // ── Trackpad tab: voice type → laptop cursor ─────────────────────────────
  await page.click("#menu");
  await page.click('#nav button[data-tab="touch"]');
  await page.waitForSelector('.view[data-view="touch"].on');
  check("trackpad has a voice-type mic and clipboard insert button", (await page.locator("#typemic").count()) === 1 && (await page.locator("#clipinsert").count()) === 1);

  await page.evaluate(() => {
    window.SpeechRecognition = class {
      start() { window.testSpeech = this; this.onstart?.(); }
      abort() { this.onend?.(); }
    };
  });
  await page.click("#typemic");
  await page.waitForFunction(() => !!window.testSpeech, null, { timeout: 4000 });
  const VOICE_TEXT = "Voice typed sentence for the laptop cursor";
  await page.evaluate((t) => window.testSpeech.onresult({ results: [[{ transcript: t }]] }), VOICE_TEXT);
  const voiceTyped = await waitUntil(async () => (await fieldValue()).includes(VOICE_TEXT), 10_000);
  check("speaking on the phone types the text at the laptop cursor", voiceTyped, `value="${(await fieldValue()).slice(0, 80)}"`);
  check("voice typing leaves the laptop clipboard alone (no Orb 'Copied' dock)", laptopClip() === CLIP_SENTINEL, laptopClip().slice(0, 60));

  // ── Phone clipboard → laptop cursor ───────────────────────────────────────
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: async () => "Phone clipboard line for the laptop 456" },
    });
  });
  await page.click("#clipinsert");
  const clipTyped = await waitUntil(async () => (await fieldValue()).includes("Phone clipboard line for the laptop 456"), 10_000);
  check("'Insert phone clipboard at laptop cursor' inserts it on the laptop", clipTyped, `value="${(await fieldValue()).slice(0, 100)}"`);
  check("phone clipboard insert leaves the laptop clipboard alone", laptopClip() === CLIP_SENTINEL, laptopClip().slice(0, 60));

  // ── Error paths on the phone trackpad ────────────────────────────────────
  // 1) Clipboard read failure shows the clipboard message.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: async () => { throw new Error("denied"); } },
    });
  });
  await page.click("#clipinsert");
  let toastText = (((await page.locator("#toast span").textContent().catch(() => "")) || ".").trim());
  check("clipboard read failure shows the clipboard message", /Clipboard unavailable/i.test(toastText), toastText.slice(0, 80));

  // 2) Insert failure shows the real insert error, not "Clipboard unavailable".
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: async () => "Phone text that cannot be typed" },
    });
  });
  await page.route("**/api/pc/insert", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: false, error: "I can't insert here — no typing field has focus. Focus a text field on the laptop and try again." }),
    })
  );
  await page.click("#clipinsert");
  const toastHasInsertError = await waitUntil(async () => {
    const t = (((await page.locator("#toast span").textContent().catch(() => "")) || "").trim());
    return /no typing field has focus/i.test(t);
  }, 4000);
  toastText = (((await page.locator("#toast span").textContent().catch(() => "")) || ".").trim());
  check(
    "insert failure shows the real insert error instead of 'Clipboard unavailable'",
    toastHasInsertError && !/Clipboard unavailable/i.test(toastText),
    toastText.slice(0, 90)
  );
  await page.unroute("**/api/pc/insert");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: async () => "Phone clipboard line for the laptop 456" },
    });
  });

  // ── Electron Orb command bar receives phone typing too ───────────────────
  try {
    const orbBrowser = await chromium.connectOverCDP("http://127.0.0.1:9228", { timeout: 3000 });
    const orbPage = orbBrowser.contexts()[0].pages()[0];
    const orbInput = orbPage.locator("main.orb-surface .orb-panel form input");
    if (!(await orbInput.isVisible().catch(() => false))) {
      await orbPage.locator(".island-glass canvas").click().catch(() => {});
      await sleep(600);
    }
    const focused = await focusProcessWindow("Get-Process electron | Where-Object {$_.MainWindowTitle -like '*JARVIS ORB*'} | Select-Object -First 1 | ForEach-Object { \"$($_.Id) $($_.MainWindowHandle)\" }");
    await sleep(250);
    await orbInput.click().catch(() => {});
    await sleep(150);
    await orbInput.fill("").catch(() => {});
    await sleep(150);
    const before = await orbInput.inputValue().catch(() => "");
    const res = await fetch("http://127.0.0.1:3000/api/clipboard/insert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "orb command bar text 321", cursor: true }),
    }).then((r) => r.json());
    await sleep(1400);
    const after = await orbInput.inputValue().catch(() => "");
    const dockText = await orbPage.evaluate(() => document.querySelector("[data-copy-dock]")?.textContent || "").catch(() => "");
    check(
      "phone-style cursor insert types into the Orb command bar without copying to the clipboard",
      focused.ok === true && res.ok === true && before === "" && after.includes("orb command bar text 321") && laptopClip() === CLIP_SENTINEL && !dockText.includes("orb command bar text 321"),
      `${JSON.stringify({ focused, res }).slice(0, 120)} | after="${after.slice(0, 60)}" clip=${laptopClip().slice(0, 30)} dock="${dockText.slice(0, 40)}"`
    );
  } catch (e) {
    check("Electron Orb command bar cursor insert (orb debug port required)", false, String(e?.message || e).slice(0, 120));
  }

  // ── Laptop clipboard → phone cursor via the Jarvis Universal Keyboard ─────
  // Pair a fake phone device (bearer token) and simulate the keyboard IME
  // session: connect, keep a poll open, and decrypt what the laptop sends.
  const pair = await fetch(BROKER + new URL(broker.pairingUrl()).pathname + "?json=1", { headers: { Accept: "application/json" } }).catch(() => null);
  let token = pair && pair.ok ? (await pair.json()).token : "";
  if (!token) {
    // pairing URL host must be loopback; rebuild from the pathname
    const p = new URL(broker.pairingUrl());
    const res = await fetch(`http://127.0.0.1:${PORT}${p.pathname}?json=1`, { headers: { Accept: "application/json" } });
    token = (await res.json()).token;
  }
  const authHeaders = { "Content-Type": "application/json", Authorization: "Bearer " + token };
  const act = (body) => fetch(BROKER + "/api/continuity/action", { method: "POST", headers: authHeaders, body: JSON.stringify(body) }).then((r) => r.json());
  const session = randomUUID();
  const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pub = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const connected = await act({ action: "keyboardPoll", op: "connect", session, pub });
  let secret = null;
  if (connected.pub) {
    const shared = diffieHellman({ privateKey: keys.privateKey, publicKey: createPublicKey({ key: Buffer.from(connected.pub, "base64"), type: "spki", format: "der" }) });
    secret = createHash("sha256").update(shared).digest();
  }
  check("Universal Keyboard session connects", !!secret);
  if (secret) {
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Set-Clipboard -Value 'Laptop clipboard line for the phone 789'"], { windowsHide: true, timeout: 8000 });
    // Keep an IME-style long-poll loop running so the keyboard session stays
    // fresh while the laptop reads its clipboard.
    const packets = [];
    let stopPolls = false;
    const pollLoop = (async () => {
      while (!stopPolls && packets.length === 0) {
        const r = await fetch(BROKER + "/api/continuity/action", { method: "POST", headers: authHeaders, body: JSON.stringify({ action: "keyboardPoll", op: "poll", session }) }).then((x) => x.json()).catch(() => null);
        if (r && Array.isArray(r.keys) && r.keys.length) packets.push(...r.keys);
      }
    })();
    await sleep(300);
    const insertRes = await act({ action: "keyboardInsert" });
    const gotPacket = await Promise.race([pollLoop.then(() => true), sleep(4000).then(() => false)]);
    stopPolls = true;
    let decoded = null;
    try {
      if (gotPacket && packets[0]) {
        const packet = packets[0];
        const raw = Buffer.from(packet.data, "base64");
        const decipher = createDecipheriv("aes-256-gcm", secret, raw.subarray(0, 12));
        decipher.setAAD(Buffer.from(session + ":" + packet.seq));
        decipher.setAuthTag(raw.subarray(raw.length - 16));
        decoded = JSON.parse(Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]).toString("utf8"));
      }
    } catch (e) {
      decoded = { error: String(e) };
    }
    check(
      "phone 'Insert on phone cursor' asks the laptop clipboard to type on the phone",
      insertRes.ok === true && decoded && decoded.key === "text" && decoded.text === "Laptop clipboard line for the phone 789",
      `${JSON.stringify(insertRes).slice(0, 80)} | ${JSON.stringify(decoded).slice(0, 110)}`
    );
    stopPolls = true;
    await act({ action: "keyboardPoll", op: "stop", session }).catch(() => {});
  }
  check("no phone page errors", consoleErrors.filter((e) => !/ResizeObserver|play\(\) request was interrupted/i.test(e)).length === 0, consoleErrors.slice(0, 2).join(" | "));
} catch (e) {
  check("run finished without throwing", false, String(e && e.message ? e.message : e));
} finally {
  await browser.close();
  for (const d of broker.listDevices()) if (!previouslyPaired.has(d.id)) broker.revokeDevice(d.id);
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
