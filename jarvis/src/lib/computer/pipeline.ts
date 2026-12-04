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
import zlib from "zlib";
import { callJsonLlm, llmFailureMessage } from "@/lib/llm/fastJson";
import { getDesktopContext, openPath, sleep } from "./desktop";
import { resolveWorkspaceDir } from "./code";
import { looksLikeReportPipeline } from "./intent";

export interface PipelineResult {
  ok: boolean;
  reply: string;
  /** "extract": document → spreadsheet. "report": sheet/document → words. */
  direction?: "extract" | "report";
  csv?: string;
  chart?: string;
  rows?: number;
  columns?: string[];
  /** Report direction: the one-page summary that was written. */
  summary?: string;
  /** Report direction: who the summary was emailed to, when it was. */
  emailedTo?: string;
}

const DOC_EXT = [".pdf", ".csv", ".txt", ".md", ".docx", ".json", ".xlsx", ".tsv"];

// ── .xlsx without a dependency ──────────────────────────────────────────────
//
// A workbook is a ZIP of XML, and Node already ships the inflater, so the
// reader is a small central-directory walk plus two regex passes. No package,
// no Office install, no network — it only needs the cell text, which is all a
// summary consumes.

function xmlText(s: string): string {
  return s
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, "&");
}

function unzip(buf: Buffer, wanted: (name: string) => boolean): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return out;

  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
    if (!wanted(name)) continue;
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(start, start + compSize);
    try {
      out.set(name, method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw));
    } catch {
      // a protected or corrupt entry: skip it, the rest still reads
    }
  }
  return out;
}

function xlsxToText(buf: Buffer): string {
  const files = unzip(
    buf,
    (n) => n === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet1\.xml$/.test(n)
  );
  const shared: string[] = [];
  const strings = files.get("xl/sharedStrings.xml")?.toString("utf8") ?? "";
  for (const m of strings.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(xmlText(m[1]));

  const sheet = files.get("xl/worksheets/sheet1.xml")?.toString("utf8") ?? "";
  const lines: string[] = [];
  for (const row of sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const c of row[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = c[1];
      const body = c[2];
      const type = /t="([^"]+)"/.exec(attrs)?.[1] ?? "";
      let value = "";
      if (type === "s") {
        const idx = Number(/<v>\s*(\d+)\s*<\/v>/.exec(body)?.[1] ?? -1);
        value = shared[idx] ?? "";
      } else if (type === "inlineStr") {
        value = xmlText(body);
      } else {
        value = (/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "").trim();
      }
      if (value) cells.push(value);
    }
    if (cells.length) lines.push(cells.join("\t"));
  }
  return lines.join("\n");
}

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
    if (ext === ".xlsx") {
      const text = xlsxToText(await fs.readFile(file));
      return text.trim() ? { text, engine: "xlsx reader" } : null;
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
    system: `The user is naming a document or spreadsheet they want worked on. Which file is it?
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

// ── The other direction: data → words ──────────────────────────────────────

interface TableStats {
  column: string;
  sum: number;
  average: number;
  min: number;
  max: number;
  count: number;
  top: Array<{ label: string; value: number }>;
}

function fmt(n: number): string {
  return Number.isInteger(n) ? n.toLocaleString("en-US") : n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/**
 * Strict cell → number. `Number("")` is 0, so a text column would otherwise
 * look like a column of zeros and win the "which column do we total?" vote.
 */
function cellNumber(v: unknown): number {
  const s = String(v ?? "").trim().replace(/,/g, "");
  if (!/^[-+]?[$\u20ac\u00a3\u20b9]?\s?\d+(\.\d+)?$/.test(s)) return NaN;
  return Number(s.replace(/[^0-9.+-]/g, ""));
}

/** The first column that is mostly numbers — the one a summary would total. */
function tableStats(table: Table): TableStats | null {
  for (let c = 0; c < Math.max(1, table.columns.length); c++) {
    const values = table.rows.map((r) => cellNumber(r[c])).filter((v) => Number.isFinite(v));
    if (values.length < 2 || values.length < table.rows.length * 0.5) continue;

    const labelCol = table.columns.findIndex((_, i) => i !== c);
    const top = table.rows
      .map((r) => ({
        label: String(r[labelCol >= 0 ? labelCol : 0] ?? "").slice(0, 40),
        value: cellNumber(r[c]),
      }))
      .filter((d) => Number.isFinite(d.value))
      .sort((a, b) => b.value - a.value)
      .slice(0, 3);

    const sum = values.reduce((a, b) => a + b, 0);
    return {
      column: table.columns[c] || `column ${c + 1}`,
      sum,
      average: sum / values.length,
      min: Math.min(...values),
      max: Math.max(...values),
      count: values.length,
      top,
    };
  }
  return null;
}

/** The facts that hold with no model, no quota and no network. */
function fallbackReportFacts(table: Table, stats: TableStats | null, sourceName: string): string[] {
  const facts = [`${table.rows.length} rows read from ${sourceName}.`];
  if (stats) {
    facts.push(
      `Total ${stats.column}: ${fmt(stats.sum)} across ${stats.count} records (average ${fmt(stats.average)}).`
    );
    facts.push(`Range: ${fmt(stats.min)} to ${fmt(stats.max)}.`);
    if (stats.top.length) {
      facts.push(`Largest: ${stats.top.map((t) => `${t.label} (${fmt(t.value)})`).join(", ")}.`);
    }
  } else {
    facts.push(`Columns: ${table.columns.join(", ")}.`);
  }
  return facts;
}

/** A one-page, print-ready document. No dependency, opens in any browser. */
function renderSummaryHtml(input: {
  title: string;
  source: string;
  headline: string;
  facts: string[];
  points: string[];
}): string {
  const bullet = (s: string) => `    <li>${escapeHtml(s)}</li>`;
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(input.title)}</title>
<style>
  @page { margin: 18mm; }
  body { margin: 0; background: #fff; color: #1a2230; font-family: 'Segoe UI', system-ui, sans-serif; }
  main { max-width: 720px; margin: 0 auto; padding: 36px 30px; }
  .eyebrow { font-size: 11px; letter-spacing: .16em; text-transform: uppercase; color: #5b7c99; }
  h1 { font-size: 25px; line-height: 1.25; margin: 10px 0 6px; }
  .source { font-size: 12px; color: #6b7c8f; margin-bottom: 22px; }
  .facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; margin-bottom: 24px; }
  .fact { border: 1px solid #e1e8f0; border-radius: 8px; padding: 10px 12px; font-size: 13px; color: #22303f; background: #f8fbfe; }
  h2 { font-size: 13px; letter-spacing: .12em; text-transform: uppercase; color: #5b7c99; margin: 0 0 10px; }
  li { font-size: 14px; line-height: 1.6; margin-bottom: 8px; }
  footer { margin-top: 28px; border-top: 1px solid #e1e8f0; padding-top: 10px; font-size: 11px; color: #8395a8; }
</style></head>
<body><main>
  <div class="eyebrow">One-page summary</div>
  <h1>${escapeHtml(input.headline)}</h1>
  <div class="source">Source: ${escapeHtml(input.source)}</div>
  <div class="facts">${input.facts.map((f) => `<div class="fact">${escapeHtml(f)}</div>`).join("")}</div>
  <h2>Key points</h2>
  <ul>
${input.points.map(bullet).join("\n")}
  </ul>
  <footer>Written by JARVIS on ${escapeHtml(new Date().toLocaleString())} — every figure comes from the source file.</footer>
</main></body></html>`;
}

/** Hand the finished summary to the app's own mail route (same receipts, same config). */
async function emailSummary(input: {
  to: string;
  subject: string;
  text: string;
}): Promise<{ ok: boolean; detail: string }> {
  const base = process.env.INTERNAL_API_URL || "http://127.0.0.1:3000";
  try {
    const res = await fetch(`${base}/api/send-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: input.to, subject: input.subject, text: input.text }),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (res.ok && data?.success) return { ok: true, detail: `accepted for ${input.to}` };
    if (data?.setup) {
      return {
        ok: false,
        detail: "email isn't configured yet — add EMAIL_USER and EMAIL_PASS to jarvis/.env.local",
      };
    }
    // The route separates the headline error from the cause; keep both, or the
    // user only ever sees "Failed to send email" and cannot act on it. Collapse
    // the provider's multi-line stack into one readable clause.
    const reason = [data?.error, data?.details]
      .filter(Boolean)
      .join(" — ")
      .replace(/\s+/g, " ")
      .slice(0, 240);
    return { ok: false, detail: reason || `the mail service answered HTTP ${res.status}` };
  } catch (err: any) {
    return { ok: false, detail: `couldn't reach the mail service (${err?.message || "network error"})` };
  }
}

/**
 * One sentence: read the source, total it, write the one-page summary, and —
 * if asked — email it. This is the reverse of the extract pipeline, and it is
 * just as model-optional: the totals are computed, not generated.
 */
async function runReportPipeline(
  goal: string,
  opts?: { open?: boolean }
): Promise<PipelineResult> {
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
            .join("\n")}\nName one and I'll summarize it.`
        : "I couldn't find a document to summarize. Put the file on your Desktop (or name its full path) and ask again.",
    };
  }

  const doc = await readDocumentText(source);
  if (!doc || !doc.text.trim()) {
    return {
      ok: false,
      reply: `I found ${path.basename(source)} but couldn't read any text out of it (${path.extname(
        source
      )}). Nothing was written.`,
    };
  }

  const table =
    (await extractTable(goal, doc.text)) ?? tableFromText(doc.text, path.basename(source));
  if (!table) {
    return {
      ok: false,
      reply: `I read ${path.basename(source)} (${doc.engine}) but found no rows or numbers to summarize. Nothing was written.`,
    };
  }

  const name = path.basename(source);
  const stats = tableStats(table);
  const facts = fallbackReportFacts(table, stats, name);

  const raw = await callJsonLlm<Record<string, unknown>>({
    system: `You write a one-page executive summary of a data table.
Return STRICT JSON only:
{"headline":"one sentence naming the most important real number","points":["finding 1","finding 2","finding 3"],"closing":"one sentence of context or next step"}
Rules:
- Use ONLY the numbers given below. Never invent, round or extrapolate a figure.
- 3 to 5 points, each under 22 words, plain prose, no markdown, no bullet glyphs.
- Write for someone who has not seen the file: say what it is, then what it means.`,
    user: [
      `Request: ${goal}`,
      `Source: ${name}`,
      `Computed facts:\n${facts.map((f) => `- ${f}`).join("\n")}`,
      `Table (${table.rows.length} rows, columns: ${table.columns.join(", ")}):\n${toCsv(table).slice(0, 9000)}`,
    ].join("\n\n"),
    maxTokens: 700,
    temperature: 0.2,
    label: "PipelineReport",
    timeoutMs: 30_000,
  }).catch(() => null);

  const clean = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const headline = clean(raw?.headline) || (stats ? `${name}: ${fmt(stats.sum)} in total` : `Summary of ${name}`);
  const points = Array.isArray(raw?.points)
    ? (raw!.points as unknown[]).map(clean).filter(Boolean).slice(0, 5)
    : [];
  const bulletPoints = points.length ? points : facts;
  const closing = clean(raw?.closing);

  const dir = await resolveWorkspaceDir();
  const base =
    (table.title || path.basename(source, path.extname(source)))
      .replace(/[^a-z0-9_-]+/gi, "_") || "summary";
  const htmlPath = path.join(dir, `${base}-summary.html`);
  await fs.writeFile(
    htmlPath,
    renderSummaryHtml({ title: `Summary — ${table.title}`, source: `${name} (${doc.engine})`, headline, facts, points: bulletPoints }),
    "utf8"
  );
  if (opts?.open !== false) openPath(htmlPath);

  const wantsEmail = /\b(email|e-mail|mail|inbox|send)\b/i.test(goal);
  let emailedTo: string | undefined;
  let emailNote: string | null = null;
  if (wantsEmail) {
    const explicit = goal.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
    const to = explicit || process.env.EMAIL_USER || "";
    if (!to) {
      emailNote = "Email: not sent — I don't know your address. Set EMAIL_USER in jarvis/.env.local, or tell me the address.";
    } else {
      const outcome = await emailSummary({
        to,
        subject: `Summary: ${table.title || name}`,
        text: [
          headline,
          "",
          ...bulletPoints.map((p) => `- ${p}`),
          closing,
          "",
          `Source: ${name}`,
          `Document: ${htmlPath}`,
        ]
          .filter(Boolean)
          .join("\n"),
      });
      if (outcome.ok) {
        emailedTo = to;
        emailNote = `Email: sent to ${to} (${outcome.detail}).`;
      } else {
        emailNote = `Email: not sent — ${outcome.detail}. The summary is on disk.`;
      }
    }
  }

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const reply = [
    headline,
    bulletPoints.map((p) => `• ${p}`).join("\n"),
    closing,
    `One-page summary: ${htmlPath}`,
    emailNote,
    `${table.rows.length} rows × ${table.columns.length} columns from ${name} via ${doc.engine} · ${seconds}s.`,
  ]
    .filter(Boolean)
    .join("\n\n");

  return {
    ok: true,
    direction: "report",
    reply,
    summary: htmlPath,
    rows: table.rows.length,
    columns: table.columns,
    emailedTo,
  };
}

/**
 * Run the whole pipeline from one sentence.
 *
 *   "pull the totals from this PDF into a sheet and chart them"  → extract
 *   "summarize this spreadsheet into a one-page doc / email it"   → report
 */
export async function runPipeline(
  goal: string,
  opts?: { open?: boolean }
): Promise<PipelineResult> {
  if (looksLikeReportPipeline(goal)) return runReportPipeline(goal, opts);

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
  if (opts?.open !== false) openPath(csvPath);
  await sleep(1500);

  const html = renderChart(table);
  let chartPath: string | undefined;
  if (html) {
    chartPath = path.join(dir, `${table.title}-chart.html`);
    await fs.writeFile(chartPath, html, "utf8");
    if (opts?.open !== false) openPath(chartPath);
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

  return {
    ok: true,
    direction: "extract",
    reply,
    csv: csvPath,
    chart: chartPath,
    rows: table.rows.length,
    columns: table.columns,
  };
}
