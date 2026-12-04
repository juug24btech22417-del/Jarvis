// Reverse pipeline: spreadsheet → one-page summary.
//
// Run with: npx tsx tests/computerReport.test.ts
//
// Real files, real totals: it writes a genuine CSV and a genuine .xlsx (ZIP of
// XML, the same format Excel produces), asks JARVIS for a one-page summary, and
// checks the document and every figure that lands on disk. Nothing here opens a
// window: the tests pass { open: false }.

import fs from "fs/promises";
import os from "os";
import path from "path";
import zlib from "zlib";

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

// ── A real .xlsx, built from scratch ────────────────────────────────────────
// Stored (uncompressed) ZIP entries are valid, so this needs no archiver.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipStored(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.data);
    const size = entry.data.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(size, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10); // stored
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(size, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += 30 + name.length + size;
  }

  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBuf, end]);
}

function buildXlsx(rows: string[][]): Buffer {
  const sheetRows = rows
    .map((cells, r) => {
      const cs = cells
        .map((value, c) => {
          const ref = `${String.fromCharCode(65 + c)}${r + 1}`;
          const numeric = /^-?\d+(\.\d+)?$/.test(value);
          return numeric
            ? `<c r="${ref}"><v>${value}</v></c>`
            : `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
        })
        .join("");
      return `<row r="${r + 1}">${cs}</row>`;
    })
    .join("");

  return zipStored([
    {
      name: "[Content_Types].xml",
      data: Buffer.from(
        `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
        "utf8"
      ),
    },
    {
      name: "xl/workbook.xml",
      data: Buffer.from(
        `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Sheet1" sheetId="1"/></sheets></workbook>`,
        "utf8"
      ),
    },
    {
      name: "xl/worksheets/sheet1.xml",
      data: Buffer.from(
        `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`,
        "utf8"
      ),
    },
  ]);
}

async function main() {
  await loadEnv();

  const dir = path.join(os.tmpdir(), "jarvis_report_test");
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  process.env.JARVIS_CODE_DIR = dir;

  const csv = path.join(dir, "expenses.csv");
  await fs.writeFile(
    csv,
    [
      "item,amount",
      "Ergonomic chairs,4860",
      "Standing desks,7140",
      "Installation,2400",
      "Warranty,1750",
      "",
    ].join("\r\n"),
    "utf8"
  );

  const { looksLikeReportPipeline } = await import("../src/lib/computer/intent");
  console.log("\n1. Language gate picks the reverse direction");
  check(
    "take totals from sheet + one-page summary",
    looksLikeReportPipeline("take the totals from this spreadsheet and write a one-page summary")
  );
  check(
    "summarize sheet and email it to me",
    looksLikeReportPipeline("summarize my expenses sheet and email it to me")
  );
  check(
    "extract into a sheet is NOT the reverse",
    !looksLikeReportPipeline("pull the invoice totals from this pdf into my spreadsheet")
  );
  check("plain chat is not a pipeline", !looksLikeReportPipeline("summarize what we talked about yesterday"));

  const { runPipeline } = await import("../src/lib/computer/pipeline");

  console.log("\n2. Real CSV → one-page summary");
  const started = Date.now();
  const result = await runPipeline(
    `take the totals from ${csv.replace(/\\/g, "/")} and write a one-page summary`,
    { open: false }
  );
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log("     " + result.reply.split("\n").join("\n     "));

  check("pipeline succeeded", result.ok === true, result.reply);
  check("direction is report", result.direction === "report", String(result.direction));
  check("summary path returned", Boolean(result.summary), String(result.summary));

  const html = result.summary ? await fs.readFile(result.summary, "utf8").catch(() => "") : "";
  check("summary document exists", html.length > 500, `${html.length} bytes`);
  check("it is a complete HTML page", /<!doctype html>/i.test(html) && /<\/html>/i.test(html));
  check("it prints as one page", /@page/.test(html));
  check("it names the source", html.includes("expenses.csv"));
  const total = 4860 + 7140 + 2400 + 1750;
  check(
    "the real total is in the document",
    html.includes(total.toLocaleString("en-US")) || html.includes(String(total)),
    `looking for ${total}`
  );
  check("it lists the largest line items", /Standing desks/i.test(html), html.slice(0, 200));

  console.log("\n3. Real .xlsx → one-page summary");
  const xlsx = path.join(dir, "q4-spend.xlsx");
  await fs.writeFile(
    xlsx,
    buildXlsx([
      ["item", "amount"],
      ["Software licences", "12000"],
      ["Cloud hosting", "8400"],
      ["Contractors", "15250"],
    ])
  );
  const xlsxResult = await runPipeline(
    `summarize ${xlsx.replace(/\\/g, "/")} into a one-page summary`,
    { open: false }
  );
  console.log("     " + xlsxResult.reply.split("\n").join("\n     "));
  check("xlsx pipeline succeeded", xlsxResult.ok === true, xlsxResult.reply);
  const xlsxHtml = xlsxResult.summary ? await fs.readFile(xlsxResult.summary, "utf8").catch(() => "") : "";
  check("xlsx summary written", xlsxHtml.length > 500, `${xlsxHtml.length} bytes`);
  check(
    "xlsx total is real (35,650)",
    xlsxHtml.includes("35,650") || xlsxHtml.includes("35650"),
    xlsxHtml.slice(0, 300)
  );
  check("xlsx rows were read", /Software licences/i.test(xlsxHtml) || /Contractors/i.test(xlsxHtml));

  console.log(`\nTotal pipeline time: ${seconds}s (CSV).`);
  console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
