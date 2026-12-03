// Computer-control tests.
//
// Run with: npx tsx tests/computer.test.ts
//
// The first half is offline (language gate). The second half is REAL: it asks
// JARVIS to write code, which opens a real editor on this machine, types the
// code with real keystrokes, saves it, and then this test reads the file back
// from disk to prove it.

import fs from "fs/promises";
import os from "os";
import path from "path";

// Tests run outside Next, so pull the provider keys out of .env ourselves.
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

  // Dynamic imports: they must see the env loaded above.
  const { looksLikeComputerRequest, detectComputerTask } = await import("../src/lib/computer/intent");

  console.log("\n1. Language gate (offline) — shouldn't hijack ordinary chat");
  check("write code into my editor", looksLikeComputerRequest("write a python script into my editor that reverses a string"));
  check("stuck on a problem + code", looksLikeComputerRequest("i'm stuck on this problem, write the code for it"));
  check("teach me an app", looksLikeComputerRequest("teach me how to export a PDF from this app"));
  check("do it for me", looksLikeComputerRequest("do it for me, turn on dark mode in settings"));
  check(
    "concept question stays chat",
    !looksLikeComputerRequest("what is a closure in javascript?"),
    "should be false"
  );
  check(
    "explain stays chat",
    !looksLikeComputerRequest("explain what this error means: cannot read property of undefined")
  );
  check("weather stays chat", !looksLikeComputerRequest("what's the weather today"));

  console.log("\n2. Classifier on real phrasings (network)");
  const { visionAvailable } = await import("../src/lib/computer/vision");
  const cases: Array<[string, string]> = [
    ["write this in vs code: a python function that reverses a string", "code"],
    ["i'm stuck writing a binary search, type the code into my project", "code"],
    ["teach me how to export this document as a PDF", "guide"],
    ["show me how to turn on dark mode in this app", "guide"],
    ["what is a closure in javascript", "none"],
    ["i'm feeling low today", "none"],
  ];
  for (const [text, expected] of cases) {
    const task = await detectComputerTask(text);
    check(`"${text.slice(0, 46)}…" → ${expected}`, task.mode === expected, `got ${task.mode}`);
  }

  console.log(`\n   vision provider: ${visionAvailable() ? "available" : "missing GEMINI_API_KEY"}`);

  // ── Real end-to-end: type code into a real editor ────────────────────────
  console.log("\n3. Real editor test — JARVIS types code and saves it");
  const dir = path.join(os.tmpdir(), "jarvis_computer_test");
  await fs.mkdir(dir, { recursive: true });

  const { writeCodeToEditor } = await import("../src/lib/computer/code");
  const started = Date.now();
  const result = await writeCodeToEditor(
    "a JavaScript function called isEven that returns true for even numbers",
    { language: "javascript", path: dir }
  );
  const seconds = ((Date.now() - started) / 1000).toFixed(1);

  check("file created", Boolean(result.file), JSON.stringify(result));
  if (result.file) {
    const onDisk = await fs.readFile(result.file, "utf8").catch(() => "");
    check("file contains real code", /function|const|=>/.test(onDisk), onDisk.slice(0, 120));
    check("isEven present", /isEven/.test(onDisk), onDisk.slice(0, 120));
    check("declared ok", result.ok === true, result.reply);
    check("keystrokes used (visible typing)", result.visible === true, `typed=${result.typed}`);
    console.log(`     file: ${result.file} (${onDisk.length} chars in ${seconds}s)`);
  }

  // ── Real overlay test: the ring process runs and exits ──────────────────
  console.log("\n4. Highlight overlay");
  const { highlightRect } = await import("../src/lib/computer/desktop");
  const { spawn } = await import("child_process");
  const script = path.join(process.cwd(), "scripts", "screen-highlight.ps1");
  const exit = await new Promise<number>((resolve) => {
    const child = spawn(
      "powershell",
      ["-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-X", "40", "-Y", "40", "-W", "160", "-H", "60", "-Label", "Test target", "-Ms", "1200"],
      { windowsHide: true }
    );
    // WPF cold start on this machine has been measured at ~22s; the assertion
    // is still that the overlay exits cleanly, not that it is fast.
    const t = setTimeout(() => {
      child.kill();
      resolve(-1);
    }, 30000);
    child.on("close", (code) => {
      clearTimeout(t);
      resolve(code ?? -1);
    });
  });
  check("overlay window shown and closed cleanly", exit === 0, `exit ${exit}`);
  highlightRect({ x: 100, y: 100, w: 120, h: 40 }, "JARVIS", 800);

  console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
