// Cross-app pipelines: one sentence that spans more than one application.
//
//   "pull the invoice totals from this PDF into my spreadsheet and chart them"
//
// The shape is always the same, whatever the apps are:
//
//   source document  →  extracted table (rows/columns)  →  a real CSV file
//                    →  opened in the spreadsheet the user has
//                    →  a chart they can look at
//
// Nothing here is per-app: the file is found from the user's own folders and
// open windows, the table is read out of the document's text, and the CSV is
// opened by its file association — which is what a spreadsheet is.

import os from "os";
import path from "path";
import fs from "fs/promises";
import { callJsonLlm, llmFailureMessage } from "@/lib/llm/fastJson";
import { getDesktopContext, openPath, sleep } from "./desktop";
import { resolveWorkspaceDir } from "./code";

export interface PipelineResult {
  ok: boolean;
  reply: string;
  csv?: string;
  chart?: string;
  rows?: number;
  columns?: string[];
}

const DOC_EXT = [".pdf", ".csv", ".txt", ".md", ".docx", ".json", ".xlsx", ".tsv"];

/** Read a document's text with the readers JARVIS already ships. */
async function readDocumentText(file: string): Promise<{ text: string; engine: string } | null> {
  const ext = path.extname(file).toLowerCase();
  try {
    if (ext === ".pdf") {
      const mod = (await import("pdf-parse")) as unknown as {
        PDFParse?: new (o: { data: Uint8Array }) => { getText: () => Promise<{ text?: string }> };
        default?: (b: Buffer) => Promise<{ text: string }>;
      };
      const bytes = await fs.readFile(file);
      if (typeof mod.PDFParse === "function") {
        const parser = new mod.PDFParse({ data: new Uint8Array(bytes) });
        const out = await parser.getText();
        return { text: out.text ?? "", engine: "pdf-parse" };
      }
      if (typeof mod.default === "function") {
        const out = await mod.default(bytes);
        return { text: out.text ?? "", engine: "pdf-parse" };
      }
      return null;
    }
    if (ext === ".docx") {
      const mammoth = (await import("mammoth")) as unknown as {
        extractRawText: (o: { path: string }) => Promise<{ value: string }>;
      };
      const out = await mammoth.extractRawText({ path: file });
      return { text: out.value, engine: "mammoth" };
    }
    if (DOC_EXT.includes(ext) && ext !== ".xlsx") {
      return { text: await fs.readFile(file, "utf8"), engine: "text reader" };
    }
  } catch {
    return null;
  }
  return null;
}

/** Documents the user has been working on, newest first. */
async function candidateDocuments(): Promise<string[]> {
  const roots = ["Desktop", "Downloads", "Documents"].map((d) => path.join(os.homedir(), d));
  const found: Array<{ file: string; mtime: number }> = [];
  for (const root of roots) {
    let entries: string[] = [];
    try {
      entries = await fs.readdir(root);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!DOC_EXT.includes(path.extname(name).toLowerCase())) continue;
      const file = path.join(root, name);
      try {
        const st = await fs.stat(file);
        if (st.isFile()) found.push({ file, mtime: st.mtimeMs });
      } catch {
        // unreadable entry
      }
    }
  }
  return found
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, 25)
    .map((f) => f.file);
}

/**
 * Which file did the user mean? An explicit path wins; otherwise the model
 * picks from the documents that are actually on disk and in the open windows.
 */
async function resolveSource(goal: string): Promise<string | null> {
  // Accept both separators: Windows takes forward slashes, and users paste
  // paths from browsers and chats that way.
  const explicit = goal.match(/([A-Za-z]:[\\/][^"'<>|\r\n]*?\.(?:pdf|csv|xlsx|txt|docx|tsv|json))/i);
  if (explicit) {
    const candidate = explicit[1].trim();
    try {
      if ((await fs.stat(candidate)).isFile()) return candidate;
    } catch {
      // keep looking
    }
  }
  const named = goal.match(/\b([\w .-]+\.(?:pdf|csv|xlsx|txt|docx|tsv|json))\b/i);
  if (named) {
    const base = named[1].trim();
    const docs = await candidateDocuments();
    const hit = docs.find((f) => path.basename(f).toLowerCase() === base.toLowerCase());
    if (hit) return hit;
  }

  const docs = await candidateDocuments();
  const ctx = await getDesktopContext();
  const windows = ctx?.windows?.map((w) => `- ${w.process}: ${w.title}`).join("\n") ?? "";

  const pick = await callJsonLlm<Record<string, unknown>>({
    system: `The user wants data pulled from a document into a spreadsheet. Which file is the source?
Return STRICT JSON only: {"file":"exact path from the list, or \\"\\" if none fits"}
Prefer the file the user's open windows point at (a PDF reader or document editor showing it). Never invent a path.`,
    user: [
      `Request: ${goal}`,
      `Documents on disk (newest first):\n${docs.map((d) => `- ${d}`).join("\n") || "(none)"}`,
      `Open windows:\n${windows || "(none)"}`,
    ].join("\n\n"),
    maxTokens: 100,
    temperature: 0,
    label: "PipelineSource",
    timeoutMs: 12_000,
  }).catch(() => null);

  const chosen = typeof pick?.file === "string" ? pick.file.trim() : "";
  if (chosen && docs.some((d) => d.toLowerCase() === chosen.toLowerCase())) return chosen;
  // No plausible match: the single newest document is the least surprising guess.
  return docs.length === 1 ? docs[0] : null;
}

interface Table {
  title: string;
  columns: string[];
  rows: Array<Array<string | number>>;
  note: string;
}

/** Turn the document's text into a table. */
async function extractTable(goal: string, text: string): Promise<Table | null> {
  const raw = await callJsonLlm<Record<string, unknown>>({
    system: `You read a document and produce the table the user asked for.
Return STRICT JSON only:
{"title":"short title, e.g. invoice_totals","columns":["label","amount"],"rows":[["Acme Ltd",1234.5],["Globex",880]],"note":"one line: what this table contains"}
Rules:
- Use the document's real numbers, exactly as written (no arithmetic, no rounding, no invention).
- Numbers must be JSON numbers, not strings.
- One row per record. Two to four columns at most.
- If the document has no tabular/numeric data at all, return {"rows":[]}.`,
    user: `Request: ${goal}\n\nDocument text:\n${text.slice(0, 14_000)}`,
    maxTokens: 1600,
    temperature: 0,
    label: "PipelineExtract",
    timeoutMs: 45_000,
  }).catch(() => null);

  if (!raw || !Array.isArray(raw.rows) || !raw.rows.length) return null;
  const rows: Array<Array<string | number>> = (raw.rows as any[])
    .filter((r) => Array.isArray(r) && r.length)
    .slice(0, 500)
    .map((r: any[]) => r.map((c: unknown) => (typeof c === "number" ? c : String(c ?? ""))));

  const columns: string[] = Array.isArray(raw.columns) && raw.columns.length
    ? (raw.columns as unknown[]).map((c) => String(c ?? "").trim()).filter(Boolean)
    : rows[0].map((_: unknown, i: number) => `column_${i + 1}`);

  const title =
    (typeof raw.title === "string" && raw.title.trim()) ||
    "export";

  return {
    title: title.replace(/[^a-z0-9_-]+/gi, "_").slice(0, 48) || "export",
    columns,
    rows,
    note: typeof raw.note === "string" ? raw.note.trim() : "",
  };
}

/**
 * Read a table out of plain text without any model.
 *
 * Free-tier providers are often rate-limited, and "pull the numbers out of this
 * document" should not stop working because of that. Any line that ends in a
 * number (optionally with a currency symbol) becomes one row, so invoices,
 * receipts and simple reports still reach the spreadsheet. The model path is
 * still preferred — it understands arbitrary layouts — this is the floor.
 */
export function tableFromText(text: string, sourceName = "document"): Table | null {
  const rows: Array<Array<string | number>> = [];
  const numberAtEnd = /(?:^|\s)([-+]?(?:[$\u20ac\u00a3\u20b9]\s?)?\d[\d.,]*(?:\.\d+)?)\s*$/;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (line.length < 4 || line.length > 200) continue;
    const m = line.match(numberAtEnd);
    if (!m) continue;
    const numberText = m[1];
    const label = line.slice(0, m.index).replace(/[.\-:;|\s]+$/, "").trim();
    if (label.length < 2) continue;
    // A line that is mostly digits is a date, a page number or a total row
    // header — not a record with a label.
    if (/^[\d\s.,:/-]+$/.test(label)) continue;
    const value = Number(numberText.replace(/[^\d.+-]/g, ""));
    if (!Number.isFinite(value)) continue;
    rows.push([label.slice(0, 80), value]);
  }

  if (rows.length < 2) return null;
  return {
    title: sourceName.replace(/[^a-z0-9_-]+/gi, "_").replace(/_+/g, "_").slice(0, 40) || "export",
    columns: ["item", "amount"],
    rows: rows.slice(0, 500),
    note: `Extracted ${rows.length} rows from ${sourceName}.`,
  };
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(table: Table): string {
  const lines = [table.columns.map(csvCell).join(",")];
  for (const row of table.rows) lines.push(row.map(csvCell).join(","));
  return lines.join("\r\n") + "\r\n";
}

// ── Chart ───────────────────────────────────────────────────────────────────

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * A self-contained SVG chart. It needs no package, no network and no
 * spreadsheet automation, so "chart them" works on any machine.
 */
function renderChart(table: Table): string | null {
  const numericCol = table.columns.findIndex((_, i) =>
    table.rows.every((r) => typeof r[i] === "number" || /^-?\d+(\.\d+)?$/.test(String(r[i] ?? "").trim()))
  );
  if (numericCol < 0 || table.rows.length === 0) return null;
  const labelCol = table.columns.findIndex((_, i) => i !== numericCol);

  const data = table.rows.map((r) => ({
    label: labelCol >= 0 ? String(r[labelCol] ?? "") : `#${table.rows.indexOf(r) + 1}`,
    value: Number(r[numericCol]),
  })).filter((d) => Number.isFinite(d.value));
  if (!data.length) return null;

  const max = Math.max(...data.map((d) => Math.abs(d.value))) || 1;
  const W = 860;
  const barH = 30;
  const gap = 14;
  const left = 220;
  const H = data.length * (barH + gap) + 90;

  const bars = data
    .map((d, i) => {
      const y = 60 + i * (barH + gap);
      const w = Math.max(2, (Math.abs(d.value) / max) * (W - left - 90));
      return `
    <text x="${left - 12}" y="${y + barH / 2 + 6}" text-anchor="end" font-size="14" fill="#c9e9ff">${escapeHtml(
      d.label.slice(0, 28)
    )}</text>
    <rect x="${left}" y="${y}" width="${w}" height="${barH}" rx="4" fill="url(#g)"/>
    <text x="${left + w + 10}" y="${y + barH / 2 + 6}" font-size="13" fill="#8DE3FF">${escapeHtml(
      d.value.toLocaleString()
    )}</text>`;
    })
    .join("");

  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(table.title)} — chart</title>
<style>
  body{margin:0;background:#05070d;color:#dff3ff;font-family:'Segoe UI',system-ui,sans-serif}
  main{padding:28px}
  h1{font-size:17px;letter-spacing:.14em;text-transform:uppercase;color:#8DE3FF;margin:0 0 6px}
  p{color:#7f9bb0;font-size:13px;margin:0 0 18px}
</style></head>
<body><main>
  <h1>${escapeHtml(table.title.replace(/_/g, " "))}</h1>
  <p>${escapeHtml(table.columns[numericCol])} by ${escapeHtml(
    labelCol >= 0 ? table.columns[labelCol] : "row"
  )} · ${data.length} rows</p>
  <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#2563eb"/><stop offset="100%" stop-color="#6EE7A8"/>
    </linearGradient></defs>
    ${bars}
  </svg>
</main></body></html>`;
}

/**
 * Run the whole pipeline from one sentence: find the document, extract the
 * table, write a real CSV, open it in the spreadsheet and show the chart.
 */
export async function runPipeline(goal: string): Promise<PipelineResult> {
  const started = Date.now();
  const source = await resolveSource(goal);
  if (!source) {
    const docs = await candidateDocuments();
    return {
      ok: false,
      reply: docs.length
        ? `I couldn't tell which document you meant. The ones I can see:\n${docs
            .slice(0, 8)
            .map((d) => `- ${d}`)
            .join("\n")}\nName one and I'll pull the data out.`
        : "I couldn't find a document to read. Put the file on your Desktop (or name its full path) and ask again.",
    };
  }

  const doc = await readDocumentText(source);
  if (!doc || !doc.text.trim()) {
    return {
      ok: false,
      reply: `I found ${path.basename(source)} but couldn't read any text out of it (${path.extname(
        source
      )}). Nothing was created.`,
    };
  }

  // Model first (it copes with arbitrary layouts), then the built-in reader so
  // the pipeline still delivers a spreadsheet when every provider is down.
  const table =
    (await extractTable(goal, doc.text)) ?? tableFromText(doc.text, path.basename(source));
  if (!table) {
    return {
      ok: false,
      reply: `I read ${path.basename(source)} (${doc.engine}) but found no numbers worth putting in a table. ${llmFailureMessage(
        "reach the extraction model"
      )}`,
    };
  }

  const dir = await resolveWorkspaceDir();
  const csvPath = path.join(dir, `${table.title}.csv`);
  await fs.writeFile(csvPath, toCsv(table), "utf8");

  // Open the CSV: the OS association for .csv is the user's spreadsheet.
  openPath(csvPath);
  await sleep(1500);

  const html = renderChart(table);
  let chartPath: string | undefined;
  if (html) {
    chartPath = path.join(dir, `${table.title}-chart.html`);
    await fs.writeFile(chartPath, html, "utf8");
    openPath(chartPath);
  }

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const reply = [
    table.note || `Extracted ${table.rows.length} rows from ${path.basename(source)}.`,
    `Spreadsheet: ${csvPath} (${table.rows.length} rows × ${table.columns.length} columns)`,
    chartPath
      ? `Chart: ${chartPath} — opened in your browser.`
      : "No numeric column found, so I made the spreadsheet without a chart.",
    `Opened both. Source: ${path.basename(source)} via ${doc.engine} · ${seconds}s.`,
  ].join("\n");

  return { ok: true, reply, csv: csvPath, chart: chartPath, rows: table.rows.length, columns: table.columns };
}
