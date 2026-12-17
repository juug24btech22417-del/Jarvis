import { chromium } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";

const PORT = process.env.JARVIS_ORB_DEBUG_PORT || "9228";
const OUT_DIR = path.resolve("..", "reports", "synapse-live-orb-challenge");
const SHOT_DIR = path.join(OUT_DIR, "screenshots");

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
    const stateEl = document.querySelector("[data-orb-state]");
    const state = stateEl?.textContent?.trim() || "";
    const island = document.querySelector(".jarvis-island");
    const dataState = island?.getAttribute("data-orb-state") || "";
    return { text, state: dataState || state };
  });
}

async function askOrb(page, prompt, waitMaxMs = 28_000) {
  const input = await ensureComposerOpen(page);
  const before = await readOrbReply(page);
  const tSubmit = Date.now();

  await input.fill(prompt);
  await input.press("Enter");

  let firstStateChangeMs = null;
  let replyText = "";
  let finalState = "idle";
  let lastText = before.text;
  let stableCount = 0;

  while (Date.now() - tSubmit < waitMaxMs) {
    await sleep(450);
    const cur = await readOrbReply(page);
    if (firstStateChangeMs === null && (cur.state !== "idle" || cur.text !== before.text)) {
      firstStateChangeMs = Date.now() - tSubmit;
    }
    if (cur.text && cur.text !== before.text) {
      if (cur.text === lastText && (cur.state === "idle" || cur.state === "speaking" || cur.state === "STANDBY")) {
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
    replyText = cur.text === before.text ? "(no new reply within timeout)" : cur.text;
    finalState = cur.state;
  }

  const totalMs = Date.now() - tSubmit;
  return {
    prompt,
    reply: replyText,
    firstResponseMs: firstStateChangeMs,
    totalMs,
    finalState,
  };
}

async function main() {
  await fs.mkdir(SHOT_DIR, { recursive: true });

  // Prepare sandbox directories for File Explorer & Coding challenges (Jarvis does the work, not us)
  const ch12Dir = path.join(os.tmpdir(), "jarvis_orb_ch12");
  await fs.rm(ch12Dir, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(ch12Dir, { recursive: true });
  await fs.writeFile(path.join(ch12Dir, "notes.txt"), "meeting notes", "utf8");
  await fs.writeFile(path.join(ch12Dir, "notes_copy.txt"), "meeting notes", "utf8");
  await fs.writeFile(path.join(ch12Dir, "report.csv"), "a,b\n1,2\n", "utf8");
  await fs.writeFile(path.join(ch12Dir, "config.json"), '{"v":1}', "utf8");

  const ch16Dir = path.join(os.tmpdir(), "jarvis_orb_ch16");
  await fs.rm(ch16Dir, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(ch16Dir, { recursive: true });
  await fs.writeFile(path.join(ch16Dir, "todo.txt"), "task 1", "utf8");
  await fs.writeFile(path.join(ch16Dir, "data.json"), '{"k":1}', "utf8");

  const browser = await connectOrb();
  const context = browser.contexts()[0];
  const page = context.pages().find((p) => p.url().includes("/orb")) ?? context.pages()[0];
  if (!page) throw new Error("Orb page not found");

  await page.locator('.jarvis-island:not([data-orb-state="booting"])').waitFor({ timeout: 15_000 });
  await page.screenshot({ path: path.join(SHOT_DIR, "00-orb-ready.png"), omitBackground: true });

  const transcript = [];

  const challenges = [
    // Challenge 1: YouTube Entertainment
    { id: "C1.1", group: "Ch1 YouTube", prompt: "Open YouTube and find something interesting for me to watch about futuristic technology." },
    { id: "C1.2", group: "Ch1 YouTube", prompt: "Pick the most interesting video and play it." },
    { id: "C1.3", group: "Ch1 YouTube", prompt: "Pause it." },
    { id: "C1.4", group: "Ch1 YouTube", prompt: "Skip forward by 30 seconds." },
    { id: "C1.5", group: "Ch1 YouTube", prompt: "Continue playing." },
    { id: "C1.6", group: "Ch1 YouTube", prompt: "Turn on subtitles." },
    { id: "C1.7", group: "Ch1 YouTube", prompt: "Actually, go back to the previous video." },

    // Challenge 2: Music & Volume
    { id: "C2.1", group: "Ch2 Music", prompt: "Play something relaxing while I study." },
    { id: "C2.2", group: "Ch2 Music", prompt: "Lower the volume a little." },
    { id: "C2.3", group: "Ch2 Music", prompt: "Pause the music." },

    // Challenge 4: Windows Settings
    { id: "C4.1", group: "Ch4 Settings", prompt: "Open Windows Settings." },
    { id: "C4.2", group: "Ch4 Settings", prompt: "Tell me my current screen resolution." },

    // Challenge 5: Calculator & Contextual Reasoning
    { id: "C5.1", group: "Ch5 Calculator", prompt: "Open Calculator and calculate 18% of 24,500." },
    { id: "C5.2", group: "Ch5 Calculator", prompt: "Divide the result by 12." },

    // Challenge 6: Screen Understanding
    { id: "C6.1", group: "Ch6 Screen", prompt: "What am I looking at right now?" },

    // Challenge 8: Conversational Continuity
    { id: "C8.1", group: "Ch8 Continuity", prompt: "Find an interesting article about artificial intelligence." },
    { id: "C8.2", group: "Ch8 Continuity", prompt: "Summarize this." },
    { id: "C8.3", group: "Ch8 Continuity", prompt: "Make that explanation simpler." },

    // Challenge 12: File Explorer Intelligence
    { id: "C12.1", group: "Ch12 Files", prompt: `Open ${ch12Dir}, organize the files by type without deleting anything, and identify duplicates.` },

    // Challenge 16: Multitasking
    { id: "C16.1", group: "Ch16 Multitask", prompt: `Play some relaxing music, research three useful Python libraries for machine learning, and organize the files inside ${ch16Dir}.` },

    // Challenge 24: Ambiguous Requests
    { id: "C24.1", group: "Ch24 Ambiguous", prompt: "Do the same thing again." },

    // Challenge 30: Unseen Generalization
    { id: "C30.1", group: "Ch30 Unseen", prompt: "Create a small Python script in my editor that prints the first 10 Fibonacci numbers." },
  ];

  for (let i = 0; i < challenges.length; i++) {
    const c = challenges[i];
    console.log(`[${c.id}] ${c.prompt}`);
    let res;
    try {
      res = await askOrb(page, c.prompt, c.id.startsWith("C30") ? 45_000 : 22_000);
    } catch (err) {
      res = { prompt: c.prompt, reply: `UI_ERROR: ${err.message}`, firstResponseMs: null, totalMs: 0, finalState: "error" };
    }
    console.log(`   -> (${res.totalMs}ms, first=${res.firstResponseMs}ms) ${res.reply.slice(0, 140).replace(/\n/g, " ")}`);
    transcript.push({ ...c, ...res });
    if (i === 0 || i === 12 || i === 18 || i === challenges.length - 1) {
      await page.screenshot({ path: path.join(SHOT_DIR, `${c.id.replace(".", "_")}.png`), omitBackground: true }).catch(() => {});
    }
    await sleep(500);
  }

  // Independent filesystem check for Ch12 & Ch16
  const ch12After = await fs.readdir(ch12Dir).catch(() => []);
  const ch16After = await fs.readdir(ch16Dir).catch(() => []);
  try { execFileSync("cmd", ["/c", "taskkill", "/IM", "CalculatorApp.exe", "/F"], { stdio: "ignore" }); } catch {}

  await fs.writeFile(
    path.join(OUT_DIR, "live-orb-transcript.json"),
    JSON.stringify({ transcript, ch12After, ch16After }, null, 2),
    "utf8"
  );
  console.log("CHALLENGE_DONE", { count: transcript.length, ch12After, ch16After });
  await browser.close();
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
