import { chromium } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

const PORT = process.env.JARVIS_ORB_DEBUG_PORT || "9228";
const OUT_DIR = path.resolve("..", "reports", "synapse-production-integration");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connectOrb() {
  const deadline = Date.now() + 30_000;
  let lastErr = "";
  while (Date.now() < deadline) {
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    } catch (e) {
      lastErr = e.message;
      await sleep(700);
    }
  }
  throw new Error(`Could not connect to Orb CDP on ${PORT}: ${lastErr}`);
}

async function ensureComposerOpen(page) {
  const input = page.locator("main.orb-surface form input");
  if (await input.isVisible().catch(() => false)) return input;
  const surface = page.locator(".island-glass canvas");
  await surface.waitFor({ state: "visible", timeout: 15_000 });
  for (let attempt = 0; attempt < 3; attempt++) {
    await surface.click({ force: true });
    await sleep(400);
    if (await input.isVisible().catch(() => false)) return input;
  }
  await input.waitFor({ state: "visible", timeout: 5_000 });
  return input;
}

async function readOrbReply(page) {
  return page.evaluate(() => {
    const bubble = document.querySelector(".orb-surface .select-text, [data-orb-reply]");
    const text = bubble ? bubble.textContent?.trim() || "" : "";
    const island = document.querySelector(".jarvis-island");
    const state = island?.getAttribute("data-orb-state") || "";
    return { text, state };
  });
}

async function askOrb(page, prompt, waitMaxMs = 24_000) {
  const input = await ensureComposerOpen(page);
  const before = await readOrbReply(page);
  const tSubmit = Date.now();
  await input.fill(prompt);
  await input.press("Enter");

  let firstResponseMs = null;
  let replyText = "";
  let finalState = "idle";
  let lastText = before.text;
  let stableCount = 0;

  while (Date.now() - tSubmit < waitMaxMs) {
    await sleep(450);
    const cur = await readOrbReply(page);
    if (firstResponseMs === null && (cur.state !== "idle" || cur.text !== before.text)) {
      firstResponseMs = Date.now() - tSubmit;
    }
    if (cur.text && cur.text !== before.text) {
      if (cur.text === lastText && (cur.state === "idle" || cur.state === "speaking")) {
        stableCount++;
        if (stableCount >= 2) {
          replyText = cur.text;
          finalState = cur.state;
          break;
        }
      } else {
        stableCount = 0;
        lastText = cur.text;
      }
    }
  }
  if (!replyText) {
    const cur = await readOrbReply(page);
    replyText = cur.text === before.text ? "(timeout)" : cur.text;
    finalState = cur.state;
  }
  return { prompt, reply: replyText, firstResponseMs, totalMs: Date.now() - tSubmit, finalState };
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });

  const ch12Dir = path.join(os.tmpdir(), "jarvis_orb_retest_ch12");
  await fs.rm(ch12Dir, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(ch12Dir, { recursive: true });
  await fs.writeFile(path.join(ch12Dir, "notes.txt"), "meeting notes", "utf8");
  await fs.writeFile(path.join(ch12Dir, "notes_copy.txt"), "meeting notes", "utf8");
  await fs.writeFile(path.join(ch12Dir, "report.csv"), "a,b\n1,2\n", "utf8");
  await fs.writeFile(path.join(ch12Dir, "config.json"), '{"v":1}', "utf8");

  const ch16Dir = path.join(os.tmpdir(), "jarvis_orb_retest_ch16");
  await fs.rm(ch16Dir, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(ch16Dir, { recursive: true });
  await fs.writeFile(path.join(ch16Dir, "todo.txt"), "task 1", "utf8");
  await fs.writeFile(path.join(ch16Dir, "data.json"), '{"k":1}', "utf8");

  const u5Dir = path.join(os.tmpdir(), "jarvis_orb_unseen_u5");
  await fs.rm(u5Dir, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(u5Dir, { recursive: true });
  await fs.writeFile(path.join(u5Dir, "alpha.txt"), "same", "utf8");
  await fs.writeFile(path.join(u5Dir, "beta.txt"), "same", "utf8");
  await fs.writeFile(path.join(u5Dir, "photo.png"), "png", "utf8");

  const browser = await connectOrb();
  const context = browser.contexts()[0];
  const page = context.pages().find((p) => p.url().includes("/orb")) ?? context.pages()[0];
  if (!page) throw new Error("Orb page not found");
  await page.locator('.jarvis-island:not([data-orb-state="booting"])').waitFor({ timeout: 15_000 });

  const original22 = [
    { id: "C1.1", prompt: "Open YouTube and find something interesting for me to watch about futuristic technology." },
    { id: "C1.2", prompt: "Pick the most interesting video and play it." },
    { id: "C1.3", prompt: "Pause it." },
    { id: "C1.4", prompt: "Skip forward by 30 seconds." },
    { id: "C1.5", prompt: "Continue playing." },
    { id: "C1.6", prompt: "Turn on subtitles." },
    { id: "C1.7", prompt: "Actually, go back to the previous video." },
    { id: "C2.1", prompt: "Play something relaxing while I study." },
    { id: "C2.2", prompt: "Lower the volume a little." },
    { id: "C2.3", prompt: "Pause the music." },
    { id: "C4.1", prompt: "Open Windows Settings." },
    { id: "C4.2", prompt: "Tell me my current screen resolution." },
    { id: "C5.1", prompt: "Open Calculator and calculate 18% of 24,500." },
    { id: "C5.2", prompt: "Divide the result by 12." },
    { id: "C6.1", prompt: "What am I looking at right now?" },
    { id: "C8.1", prompt: "Find an interesting article about artificial intelligence." },
    { id: "C8.2", prompt: "Summarize this." },
    { id: "C8.3", prompt: "Make that explanation simpler." },
    { id: "C12.1", prompt: `Open ${ch12Dir}, organize the files by type without deleting anything, and identify duplicates.` },
    { id: "C16.1", prompt: `Play some relaxing music, research three useful Python libraries for machine learning, and organize the files inside ${ch16Dir}.` },
    { id: "C24.1", prompt: "Do the same thing again." },
    { id: "C30.1", prompt: "Create a small Python script in my editor that prints the first 10 Fibonacci numbers." },
  ];

  const unseen10 = [
    { id: "U1", prompt: "Open YouTube and play a documentary about deep sea exploration." },
    { id: "U2", prompt: "Toggle fullscreen on this video." },
    { id: "U3", prompt: "Raise the volume slightly." },
    { id: "U4", prompt: "What's happening on my screen right now?" },
    { id: "U5", prompt: `Sort the files in ${u5Dir} by type and flag any duplicates without deleting anything.` },
    { id: "U6", prompt: "Calculate 25% of 16,800 and divide that by 7." },
    { id: "U7", prompt: "Multiply that result by 3." },
    { id: "U8", prompt: "Scroll down a little." },
    { id: "U9", prompt: "A little more." },
    { id: "U10", prompt: "Play upbeat study music, research two open-source vector databases, and organize nothing else." },
  ];

  const origResults = [];
  for (const c of original22) {
    console.log(`[${c.id}] ${c.prompt}`);
    const r = await askOrb(page, c.prompt, c.id === "C30.1" ? 35_000 : 22_000).catch((e) => ({ prompt: c.prompt, reply: `ERR: ${e.message}`, firstResponseMs: null, totalMs: 0, finalState: "error" }));
    console.log(`  -> (${r.totalMs}ms) ${r.reply.slice(0, 120).replace(/\n/g, " ")}`);
    origResults.push({ ...c, ...r });
    await sleep(500);
  }

  const unseenResults = [];
  for (const c of unseen10) {
    console.log(`[${c.id}] ${c.prompt}`);
    const r = await askOrb(page, c.prompt, 22_000).catch((e) => ({ prompt: c.prompt, reply: `ERR: ${e.message}`, firstResponseMs: null, totalMs: 0, finalState: "error" }));
    console.log(`  -> (${r.totalMs}ms) ${r.reply.slice(0, 120).replace(/\n/g, " ")}`);
    unseenResults.push({ ...c, ...r });
    await sleep(500);
  }

  const traces = await fetch("http://localhost:3005/api/synapse?mode=traces").then((r) => r.json()).catch(() => ({ traces: [] }));
  const ch12After = await fs.readdir(ch12Dir).catch(() => []);
  const ch16After = await fs.readdir(ch16Dir).catch(() => []);
  const u5After = await fs.readdir(u5Dir).catch(() => []);

  await fs.rm(ch12Dir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(ch16Dir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(u5Dir, { recursive: true, force: true }).catch(() => {});
  try { execFileSync("cmd", ["/c", "taskkill", "/IM", "CalculatorApp.exe", "/F"], { stdio: "ignore" }); } catch {}

  await fs.writeFile(
    path.join(OUT_DIR, "retest-results.json"),
    JSON.stringify({ origResults, unseenResults, ch12After, ch16After, u5After, traces: traces.traces || [] }, null, 2),
    "utf8"
  );
  console.log("RETEST_DONE", { orig: origResults.length, unseen: unseenResults.length, ch12After, ch16After, u5After, traceCount: (traces.traces || []).length });
  await browser.close();
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
