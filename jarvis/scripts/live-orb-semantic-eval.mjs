import fs from "fs/promises";
import os from "os";
import path from "path";
import { chromium } from "playwright";

const ORB_URL = process.env.JARVIS_ORB_URL || "http://localhost:3005";
const CDP_URL = process.env.JARVIS_CDP_URL || "http://127.0.0.1:9228";
const REPORT_DIR = path.resolve(process.cwd(), "..", "reports", "synapse-semantic-first");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ensureComposerOpen(page) {
  const input = page.locator("main.orb-surface form input");
  if (await input.isVisible().catch(() => false)) return input;
  const surface = page.locator(".island-glass canvas");
  await surface.waitFor({ state: "visible", timeout: 15_000 });
  for (let attempt = 0; attempt < 3; attempt++) {
    await surface.click({ force: true });
    await sleep(300);
    if (await input.isVisible().catch(() => false)) return input;
  }
  await input.waitFor({ state: "visible", timeout: 5_000 });
  return input;
}

async function askOrbCorrelated(page, prompt, waitMaxMs = 25000) {
  const input = await ensureComposerOpen(page);
  const prevReqId = await page.evaluate(() => window.__jarvisLastRequestId || null);
  const t0 = Date.now();
  await input.fill(prompt);
  await input.press("Enter");

  let hit = null;
  while (Date.now() - t0 < waitMaxMs) {
    await sleep(120);
    const cur = await page.evaluate((prev) => {
      const id = window.__jarvisLastRequestId || null;
      if (id && id !== prev && window.__jarvisResponses?.[id]) {
        return window.__jarvisResponses[id];
      }
      return null;
    }, prevReqId);
    if (cur) {
      hit = cur;
      break;
    }
  }
  const wallMs = Date.now() - t0;
  return {
    prompt,
    requestId: hit?.requestId || null,
    reply: hit?.content || "(timeout)",
    wallMs,
    clientTotalMs: hit?.clientTotalMs ?? null,
    timings: hit?.timings ?? null,
    synapse: hit?.synapse ?? null,
  };
}

async function main() {
  await fs.mkdir(REPORT_DIR, { recursive: true });
  const browser = await chromium.connectOverCDP(CDP_URL);
  const pages = browser.contexts().flatMap((c) => c.pages());
  const page = pages.find((p) => p.url().includes("/orb")) || pages[0];
  if (!page) throw new Error("No Orb page found on CDP");

  const retestDir = path.join(os.tmpdir(), "jarvis_sem_retest");
  const s5Dir = path.join(os.tmpdir(), "jarvis_sem_s5");
  for (const d of [retestDir, s5Dir]) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => {});
    await fs.mkdir(d, { recursive: true });
  }
  await fs.writeFile(path.join(retestDir, "notes.txt"), "hello");
  await fs.writeFile(path.join(retestDir, "notes_copy.txt"), "hello");
  await fs.writeFile(path.join(retestDir, "data.json"), '{"ok":true}');
  await fs.writeFile(path.join(s5Dir, "alpha.txt"), "dup");
  await fs.writeFile(path.join(s5Dir, "beta.txt"), "dup");
  await fs.writeFile(path.join(s5Dir, "img.png"), "PNG");

  const mediaChecks = [
    ["M1", "pause"],
    ["M2", "resume"],
    ["M3", "pause the music"],
    ["M4", "resume the music"],
    ["M5", "next song"],
    ["M6", "previous song"],
    ["M7", "pause spotify"],
  ];

  const mediaResults = [];
  for (const [id, p] of mediaChecks) {
    const r = await askOrbCorrelated(page, p, 10000);
    console.log(`[${id}] (${r.wallMs}ms) ${r.reply.slice(0, 100)}`);
    mediaResults.push({ id, ...r });
    await sleep(200);
  }

  const affectedChecks = [
    ["C4.1", "Open Windows Settings."],
    ["C4.2", "Tell me my current screen resolution."],
    ["C5.1", "Open Calculator and calculate 18% of 24,500."],
    ["C5.2", "Divide the result by 12."],
    ["C8.1", "Find an interesting article about artificial intelligence."],
    ["C8.2", "Summarize this."],
    ["C8.3", "Make that explanation simpler."],
    ["C12.1", `Open ${retestDir}, organize the files by type without deleting anything, and identify duplicates.`],
    ["C30.1", "Create a small Python script in my editor that prints the first 10 Fibonacci numbers."],
  ];

  const affectedResults = [];
  for (const [id, p] of affectedChecks) {
    const r = await askOrbCorrelated(page, p, id === "C30.1" ? 30000 : 22000);
    console.log(`[${id}] (${r.wallMs}ms) ${r.reply.slice(0, 100).replace(/\n/g, " ")}`);
    affectedResults.push({ id, ...r });
    await sleep(250);
  }

  const unseen20 = [
    ["S1", "Open YouTube and find a lecture about quantum computing."],
    ["S2", "Actually, search for neural networks instead."],
    ["S3", "Raise the volume a bit."],
    ["S4", "What is currently open on my screen?"],
    ["S5", `Organize ${s5Dir} by file type and report any duplicates without deleting anything.`],
    ["S6", "Calculate 15% of 42,000 and subtract 300 from that."],
    ["S7", "Divide that by 6."],
    ["S8", "Open Notepad."],
    ["S9", "Repeat that."],
    ["S10", "Scroll down a little."],
    ["S11", "A little more."],
    ["S12", "Play lo-fi study beats, compare two open-source SQLite alternatives, and check my screen resolution."],
    ["S13", "Calculate 12% of 5,000, add 400, and multiply the result by 2."],
    ["S14", "What is 85 divided by 0?"],
    ["S15", "Tell me what's on my screen right now without guessing."],
    ["S16", "Research two lightweight Python web frameworks and check my screen resolution."],
    ["S17", "Write a small Node.js script that prints 2 + 2 and run it to verify."],
    ["S18", "Open Calculator."],
    ["S19", "Lower the volume slightly."],
  ];

  const unseenResults = [];
  for (const [id, p] of unseen20) {
    const r = await askOrbCorrelated(page, p, id === "S17" ? 30000 : 22000);
    console.log(`[${id}] (${r.wallMs}ms) ${r.reply.slice(0, 100).replace(/\n/g, " ")}`);
    unseenResults.push({ id, ...r });
    await sleep(250);
  }

  // S20 concurrent: submit S20a (coding) and S20b (resolution) back-to-back
  const input = await ensureComposerOpen(page);
  const tS20a = Date.now();
  await input.fill("Write a Python script that prints hello world.");
  await input.press("Enter");
  await sleep(600);
  const s20b = await askOrbCorrelated(page, "What is my current screen resolution?", 12000);
  console.log(`[S20b-CONCURRENT] (${s20b.wallMs}ms) ${s20b.reply.slice(0, 100)}`);
  await sleep(6000);
  const allResponses = await page.evaluate(() => window.__jarvisResponses || {});
  const s20aEntry = Object.values(allResponses).find((x) => String(x.content).includes("hello") || String(x.content).includes(".py"));
  unseenResults.push({
    id: "S20a",
    prompt: "Write a Python script that prints hello world.",
    reply: s20aEntry?.content || "(completed async)",
    wallMs: s20aEntry ? s20aEntry.at - tS20a : 0,
    synapse: s20aEntry?.synapse ?? null,
  });
  unseenResults.push({ id: "S20b-CONCURRENT", ...s20b });

  const tracesResp = await fetch(`${ORB_URL}/api/synapse?mode=traces`).then((r) => r.json()).catch(() => ({ traces: [] }));
  const retestAfter = await fs.readdir(retestDir).catch(() => []);
  const s5After = await fs.readdir(s5Dir).catch(() => []);

  await fs.writeFile(
    path.join(REPORT_DIR, "semantic-eval-results.json"),
    JSON.stringify({ mediaResults, affectedResults, unseenResults, retestAfter, s5After, traces: tracesResp.traces || [] }, null, 2)
  );
  console.log("SEMANTIC_EVAL_DONE", {
    media: mediaResults.length,
    affected: affectedResults.length,
    unseen: unseenResults.length,
    retestAfter,
    s5After,
    traces: (tracesResp.traces || []).length,
  });
  for (const d of [retestDir, s5Dir]) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => {});
  }
  await browser.close().catch(() => {});
}

main().catch((e) => { console.error(e); process.exit(1); });
