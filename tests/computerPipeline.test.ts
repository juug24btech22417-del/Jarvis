// Cross-app pipeline test — REAL, end to end.
//
// Run with: npx tsx tests/computerPipeline.test.ts
//
// It builds a genuine PDF invoice with headless Chrome, then asks JARVIS to
// pull the totals out of it "into my spreadsheet and chart them", and checks
// the CSV and chart that land on disk. No fixtures are committed: the document,
// the extraction and the chart are all produced live.

import fs from "fs/promises";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";

let pass = 0;
let fail = 0;
let skip = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    pass++;
    console.log(`  \u2713 ${name}`);
  } else {
    fail++;
    console.log(`  \u2717 ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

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

function findChrome(): string | null {
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    path.join(os.homedir(), "AppData\\Local\\Google\\Chrome\\Application\\chrome.exe"),
  ];
  for (const c of candidates) {
    try {
      execFileSync(c, ["--version"], { stdio: "ignore" });
      return c;
    } catch {
      // try next
    }
  }
  return null;
}

async function main() {
  await loadEnv();

  const dir = path.join(os.tmpdir(), "jarvis_pipeline_test");
  await fs.mkdir(dir, { recursive: true });
  const html = path.join(dir, "invoice.html");
  const pdf = path.join(dir, "invoice.pdf");

  await fs.writeFile(
    html,
    `<html><body style="font-family:Arial;margin:40px">
      <h1>Northwind Supplies — Invoice Summary</h1>
      <table border="1" cellpadding="8" style="border-collapse:collapse">
        <tr><th>Item</th><th>Amount (USD)</th></tr>
        <tr><td>Ergonomic chairs</td><td>4,860.00</td></tr>
        <tr><td>Standing desks</td><td>7,140.00</td></tr>
        <tr><td>Installation</td><td>2,400.00</td></tr>
        <tr><td>Warranty</td><td>1,750.00</td></tr>
      </table>
      <p>Total due: 16,150.00 USD</p>
    </body></html>`,
    "utf8"
  );

  const chrome = findChrome();
  if (!chrome) {
    skip++;
    console.log("  ! headless Chrome not found — cannot build the PDF fixture");
  } else {
    execFileSync(
      chrome,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-pdf-header-footer",
        `--print-to-pdf=${pdf}`,
        `file:///${html.replace(/\\/g, "/")}`,
      ],
      { stdio: "ignore", timeout: 90_000 }
    );
  }

  const size = (await fs.stat(pdf).catch(() => null))?.size ?? 0;
  check("real PDF invoice created", size > 5000, `${size} bytes`);
  if (!size) {
    console.log(`\nSummary: ${pass} passed, ${fail} failed, ${skip} skipped.`);
    process.exitCode = fail > 0 ? 1 : 0;
    return;
  }

  const { runPipeline } = await import("../src/lib/computer/pipeline");
  process.env.JARVIS_CODE_DIR = dir;
  // Forward slashes on purpose: users paste paths that way and Windows accepts it.
  const goal = `pull the invoice totals from ${pdf.replace(/\\/g, "/")} into my spreadsheet and chart them`;

  console.log("\n1. Pipeline reads the PDF and writes a real spreadsheet");
  const started = Date.now();
  const result = await runPipeline(goal);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log("     " + result.reply.split("\n").join("\n     "));

  check("pipeline succeeded", result.ok === true, result.reply);
  check("rows extracted", (result.rows ?? 0) >= 4, `rows=${result.rows}`);
  check("column names are real", (result.columns ?? []).some((c) => /amount|total|usd/i.test(c)), JSON.stringify(result.columns));

  const csv = result.csv ? await fs.readFile(result.csv, "utf8").catch(() => "") : "";
  check("CSV exists on disk", Boolean(result.csv && csv.length > 20));
  check("CSV has the real invoices", /Ergonomic/i.test(csv) && /4860|4,860|4\.86/i.test(csv), csv.slice(0, 160));
  check("CSV is parseable (one header + data rows)", csv.trim().split(/\r?\n/).length >= 4);

  console.log("\n2. Chart");
  const chart = result.chart ? await fs.readFile(result.chart, "utf8").catch(() => "") : "";
  check("chart file created", chart.length > 300);
  check("chart holds the values", /<svg/i.test(chart) && /4,?860/.test(chart), chart.slice(0, 120));
  console.log(`     wrote ${result.csv} and ${result.chart} in ${seconds}s`);

  console.log(`\nSummary: ${pass} passed, ${fail} failed, ${skip} skipped.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
