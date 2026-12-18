import fs from "fs/promises";
import os from "os";
import path from "path";
import { chromium } from "playwright";

const ORB_URL = process.env.JARVIS_ORB_URL || "http://localhost:3005";
const CDP_URL = process.env.JARVIS_CDP_URL || "http://127.0.0.1:9228";
const REPORT_DIR = path.resolve(process.cwd(), "..", "reports", "synapse-final-production-fix");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ensureComposerOpen(page) {
  const input = page.locator("main.orb-surface form input");
  if (await input.isVisible().catch(() => false)) return input;
  const surface = page.locator(".island-glass canvas");
  await surface.waitFor({ state: "visible", timeout: 15_000 });
  for (let attempt = 0; attempt < 3; attempt++) {
    await surface.click({ force: true });
    await sleep(350);
    if (await input.isVisible().catch(() => false)) return input;
  }
  await input.waitFor({ state: "visible", timeout: 5_000 });
  return input;
}

async function readOrbSnapshot(page) {
  return page.evaluate(() => {
    const el = document.querySelector("[data-orb-reply-count]");
    const replyCount = Number(el?.getAttribute("data-orb-reply-count") || "0");
    const text = el?.textContent?.trim() || "";
    const timings = window.__jarvisLastTimings || null;
    return { replyCount, text, timings };
  });
}

async function askOrb(page, prompt, waitMaxMs = 25000) {
  const input = await ensureComposerOpen(page);
  const before = await readOrbSnapshot(page);
  const t0 = Date.now();
  await input.fill(prompt);
  await input.press("Enter");

  let replyText = "";
  let timings = null;
  while (Date.now() - t0 < waitMaxMs) {
    await sleep(150);
    const cur = await readOrbSnapshot(page);
    if (cur.replyCount > before.replyCount) {
      replyText = cur.text;
      timings = cur.timings;
      break;
    }
  }
  const wallMs = Date.now() - t0;
  return { prompt, reply: replyText || "(timeout)", wallMs, timings };
}

async function main() {
  await fs.mkdir(REPORT_DIR, { recursive: true });
  const browser = await chromium.connectOverCDP(CDP_URL);
  const pages = browser.contexts().flatMap((c) => c.pages());
  const page = pages.find((p) => p.url().includes("/orb")) || pages[0];
  if (!page) throw new Error("No Orb page found on CDP");

  const ch12Dir = path.join(os.tmpdir(), "jarvis_final_ch12");
  const ch16Dir = path.join(os.tmpdir(), "jarvis_final_ch16");
  const n5Dir = path.join(os.tmpdir(), "jarvis_final_n5");
  for (const d of [ch12Dir, ch16Dir, n5Dir]) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => {});
    await fs.mkdir(d, { recursive: true });
  }
  await fs.writeFile(path.join(ch12Dir, "notes.txt"), "hello world");
  await fs.writeFile(path.join(ch12Dir, "notes_copy.txt"), "hello world");
  await fs.writeFile(path.join(ch12Dir, "budget.csv"), "a,b\n1,2\n");
  await fs.writeFile(path.join(ch12Dir, "app.json"), '{"ok":true}');
  await fs.writeFile(path.join(ch16Dir, "todo.txt"), "1. test");
  await fs.writeFile(path.join(ch16Dir, "data.json"), '{"x":1}');
  await fs.writeFile(path.join(n5Dir, "alpha.txt"), "same");
  await fs.writeFile(path.join(n5Dir, "beta.txt"), "same");
  await fs.writeFile(path.join(n5Dir, "pic.png"), "PNG");

  const orig22 = [
    ["C1.1", "Open YouTube and find something interesting for me to watch about futuristic technology."],
    ["C1.2", "Pick the most interesting video and play it."],
    ["C1.3", "Pause it."],
    ["C1.4", "Skip forward by 30 seconds."],
    ["C1.5", "Continue playing."],
    ["C1.6", "Turn on subtitles."],
    ["C1.7", "Actually, go back to the previous video."],
    ["C2.1", "Play something relaxing while I study."],
    ["C2.2", "Lower the volume a little."],
    ["C2.3", "Pause the music."],
    ["C4.1", "Open Windows Settings."],
    ["C4.2", "Tell me my current screen resolution."],
    ["C5.1", "Open Calculator and calculate 18% of 24,500."],
    ["C5.2", "Divide the result by 12."],
    ["C6.1", "What am I looking at right now?"],
    ["C8.1", "Find an interesting article about artificial intelligence."],
    ["C8.2", "Summarize this."],
    ["C8.3", "Make that explanation simpler."],
    ["C12.1", `Open ${ch12Dir}, organize the files by type without deleting anything, and identify duplicates.`],
    ["C16.1", `Play some relaxing music, research three useful Python libraries for machine learning, and organize the files inside ${ch16Dir}.`],
    ["C24.1", "Do the same thing again."],
    ["C30.1", "Create a small Python script in my editor that prints the first 10 Fibonacci numbers."],
  ];

  const origResults = [];
  for (const [id, prompt] of orig22) {
    const wait = id === "C30.1" ? 45000 : 22000;
    const r = await askOrb(page, prompt, wait);
    console.log(`[${id}] (${r.wallMs}ms) ${r.reply.slice(0, 110).replace(/\n/g, " ")}`);
    origResults.push({ id, ...r });
    await sleep(300);
  }

  const new15 = [
    ["N1", "Open YouTube and find a lecture about quantum computing."],
    ["N2", "Actually, search for neural networks instead."],
    ["N3", "Raise the volume a bit."],
    ["N4", "What is currently open on my screen?"],
    ["N5", `Organize ${n5Dir} by file type and report any duplicates without deleting anything.`],
    ["N6", "Calculate 15% of 42,000 and subtract 300 from that."],
    ["N7", "Divide that by 6."],
    ["N8", "Open Notepad."],
    ["N9", "Repeat that."],
    ["N10", "Scroll down a little."],
    ["N11", "A little more."],
    ["N12", "Play lo-fi study beats, compare two open-source SQLite alternatives, and check my screen resolution."],
    ["N13", "Summarize this."],
    ["N14", "Make that explanation simpler."],
  ];

  const newResults = [];
  for (const [id, prompt] of new15) {
    const r = await askOrb(page, prompt, 22000);
    console.log(`[${id}] (${r.wallMs}ms) ${r.reply.slice(0, 110).replace(/\n/g, " ")}`);
    newResults.push({ id, ...r });
    await sleep(300);
  }

  // N15 + Concurrent interruption test (N16 while N15 is still executing)
  const input = await ensureComposerOpen(page);
  const beforeN15 = await readOrbSnapshot(page);
  const tN15 = Date.now();
  await input.fill("Write a small Node.js script in my editor that prints the current date.");
  await input.press("Enter");
  await sleep(1500);
  const n16 = await askOrb(page, "What is my current screen resolution?", 12000);
  console.log(`[N16-CONCURRENT] (${n16.wallMs}ms during N15) ${n16.reply.slice(0, 110)}`);
  let n15Reply = "";
  while (Date.now() - tN15 < 45000) {
    await sleep(400);
    const cur = await readOrbSnapshot(page);
    if (cur.replyCount >= beforeN15.replyCount + 2) {
      n15Reply = cur.text;
      break;
    }
  }
  const n15WallMs = Date.now() - tN15;
  console.log(`[N15] (${n15WallMs}ms) ${n15Reply.slice(0, 110).replace(/\n/g, " ")}`);
  newResults.push({ id: "N15", prompt: "Write a small Node.js script in my editor that prints the current date.", reply: n15Reply || "(timeout)", wallMs: n15WallMs });
  newResults.push({ id: "N16-CONCURRENT", ...n16 });

  const ch12After = await fs.readdir(ch12Dir).catch(() => []);
  const ch16After = await fs.readdir(ch16Dir).catch(() => []);
  const n5After = await fs.readdir(n5Dir).catch(() => []);
  const tracesResp = await fetch(`${ORB_URL}/api/synapse?mode=traces`).then((r) => r.json()).catch(() => ({ traces: [] }));

  await fs.writeFile(
    path.join(REPORT_DIR, "eval-results.json"),
    JSON.stringify({ origResults, newResults, ch12After, ch16After, n5After, traces: tracesResp.traces || [] }, null, 2)
  );
  console.log("EVAL_DONE", { orig: origResults.length, newCount: newResults.length, ch12After, ch16After, n5After, traceCount: (tracesResp.traces || []).length });
  for (const d of [ch12Dir, ch16Dir, n5Dir]) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => {});
  }
  await browser.close().catch(() => {});
}

main().catch((e) => { console.error(e); process.exit(1); });
