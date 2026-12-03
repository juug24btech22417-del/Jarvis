// Live computer-control tests against a real, visible app window.
//
// Run with: npx tsx tests/computerLive.test.ts
//
// These open Notepad on this machine and then ask JARVIS to teach / perform, so
// the screen being reasoned about is a genuine desktop, not a fixture.

import fs from "fs/promises";
import os from "os";
import path from "path";

async function loadEnv() {
  for (const file of [".env.local", ".env"]) {
    try {
      const raw = await fs.readFile(path.join(process.cwd(), file), "utf8");
      for (const line of raw.split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
        if (!m) continue;
        if (!process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
      }
    } catch {
      // no file
    }
  }
}

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    pass++;
    console.log(`  \u2713 ${name}`);
  } else {
    fail++;
    console.log(`  \u2717 ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function main() {
  await loadEnv();
  const { openPath, focusWindow, sleep } = await import("../src/lib/computer/desktop");
  const { runGuide } = await import("../src/lib/computer/guide");

  const dir = path.join(os.tmpdir(), "jarvis_guide_test");
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, "notes.txt");
  await fs.writeFile(file, "line one\nline two\n", "utf8");

  openPath(file);
  await sleep(2200);
  const focused = await focusWindow("notes.txt");
  check("test window opened and focused", Boolean(focused), "could not focus notes.txt");
  await sleep(800);

  console.log("\n1. Guide mode on a real window");
  const guide = await runGuide("teach me how to save this document as a different file name");
  check("guide produced a plan", Boolean(guide.plan), guide.reply.slice(0, 160));
  check("plan has 3+ steps", (guide.plan?.steps.length ?? 0) >= 3, String(guide.plan?.steps.length));
  check("reply is a numbered walkthrough", /(^|\n)1\.\s/.test(guide.reply), guide.reply.slice(0, 200));
  check("reply mentions following the rings or the steps", /ring|step/i.test(guide.reply));
  console.log("\n--- guide reply ---\n" + guide.reply + "\n");

  console.log("2. Real task end-to-end through the chat entry point");
  const { handleComputerRequest } = await import("../src/lib/computer");
  const handled = await handleComputerRequest(
    "teach me how to close this notepad window"
  );
  check("chat lane recognises a guide request", handled?.task.mode === "guide", JSON.stringify(handled?.task));
  check("chat lane returns a reply", Boolean(handled?.reply && handled.reply.length > 20));

  const ordinary = await handleComputerRequest("what is two plus two");
  check("ordinary chat is left alone", ordinary === null, JSON.stringify(ordinary));

  console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
