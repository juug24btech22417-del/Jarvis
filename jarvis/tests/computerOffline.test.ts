// Offline computer-control checks — no API key, no vision, no network.
//
// Run with: npx tsx tests/computerOffline.test.ts
//
// The element detector reads the real Windows UI tree of whatever is in front,
// so this test opens a real Notepad window first and rings its menus.

import fs from "fs/promises";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";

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
  const { listElements, matchElement, largestEditable } = await import("../src/lib/computer/uia");
  const { looksLikeComputerRequest, detectComputerTask } = await import("../src/lib/computer/intent");
  const { focusWindow, getDesktopContext, openPath, sleep } = await import("../src/lib/computer/desktop");

  console.log("\n1. Pipeline language gate (offline)");
  check(
    "invoice → spreadsheet + chart is a pipeline",
    looksLikeComputerRequest("pull the invoice totals from this PDF into my spreadsheet and chart them")
  );
  check(
    "extract report into excel",
    looksLikeComputerRequest("extract the table from the report into excel")
  );
  // The cheap gate is deliberately loose; the classifier is the judge, so an
  // Excel formula question is checked in section 3 where the task is decided.
  check(
    "talking about a pdf stays chat",
    !looksLikeComputerRequest("summarise this pdf for me"),
    "should be false"
  );

  console.log("\n2. Offline element detection on a real window (Notepad)");
  const file = path.join(os.tmpdir(), "jarvis_uia_probe.txt");
  await fs.writeFile(file, "hello from JARVIS", "utf8");
  openPath(file);
  await sleep(2500);
  await focusWindow("jarvis_uia_probe");
  await sleep(800);

  const ctx = await getDesktopContext();
  check("Notepad is the foreground window", /uia_probe/i.test(ctx?.foregroundTitle ?? ""), ctx?.foregroundTitle);

  // Windows 11 Notepad builds its accessible tree a moment after the window
  // appears, so poll rather than sampling once — the assertion is unchanged.
  let elements = await listElements();
  for (let i = 0; i < 8 && elements.length === 0; i++) {
    await sleep(1000);
    elements = await listElements();
  }
  check("UI tree returns named controls", elements.length > 0, `${elements.length} elements`);

  const fileMenu = matchElement("File menu", elements);
  check("finds the File menu offline", Boolean(fileMenu), JSON.stringify(elements.slice(0, 8)));
  if (fileMenu) {
    check(
      "File menu rectangle is sane",
      fileMenu.rect.w > 4 && fileMenu.rect.h > 4 && fileMenu.rect.w < 400 && fileMenu.rect.y < 900,
      JSON.stringify(fileMenu.rect)
    );
    console.log(`     “${fileMenu.label}” at ${JSON.stringify(fileMenu.rect)} (confidence ${fileMenu.confidence.toFixed(2)})`);
  }

  const edit = matchElement("edit button", elements);
  check("finds a control by partial words", Boolean(edit), "no match for 'edit button'");

  const big = largestEditable(elements, 3840, 2160);
  check("identifies the document area", Boolean(big), "no large editable element");

  console.log("\n3. Intent routing (classifier, with offline fallback)");
  const task = await detectComputerTask("pull the invoice totals from this PDF into my spreadsheet and chart them");
  check("classified as pipeline", task.mode === "pipeline", `got ${task.mode}`);

  const formula = await detectComputerTask("how do I write a formula in excel?");
  check("an Excel how-to question is not a file-writing task", formula.mode !== "pipeline", `got ${formula.mode}`);

  const zoom = await detectComputerTask("teach me how to create a meeting in zoom");
  check("teach-me-zoom routes to guide", zoom.mode === "guide", `got ${zoom.mode}`);

  // Close the probe document without saving anything personal.
  execFileSync("cmd", ["/c", "taskkill", "/IM", "notepad.exe", "/F"], { stdio: "ignore" });

  console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
