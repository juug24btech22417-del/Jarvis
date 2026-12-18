// Authoritative Synapse Unified Router — Semantic-First with Fast Local Reflex.
//
// Routing pipeline:
//   1. Receive complete instruction + unique requestId.
//   2. Fast unambiguous low-risk local Reflex (volume, mute, scroll, OS media key,
//      simple app launch, emergency stop) -> <15ms, 0 API calls.
//   3. Otherwise Cortex Semantic Planner (callJsonLlm) decomposes the instruction
//      into typed capability steps with explicit `dependsOn` dependencies.
//   4. Execute via Orchestrator (`runTaskGraph`), passing verified outputs & numbers
//      between dependent nodes, verifying real disk/window/application state, and
//      recording full objective coverage in task-scoped `WorkingMemory`.

import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import { exec } from "child_process";
import { promisify } from "util";
import {
  captureScreen,
  focusWindow,
  getDesktopContext,
  keyChord,
  openInRunningEditor,
  openPath,
  sleep,
} from "@/lib/computer/desktop";
import { resolveWorkspaceDir, uniquePath } from "@/lib/computer/code";
import { ocrElements } from "@/lib/computer/ocr";
import { callJsonLlm, llmFailureMessage } from "@/lib/llm/fastJson";
import { perceiveOnce } from "./perception";
import { getWorldModel } from "./worldModel";
import { runTaskGraph, type DagNode } from "./orchestrator";
import { redactSecrets } from "./privacy";
import { recordLatency } from "./profiler";
import { tryReflex } from "./reflex";
import { recordOutboundRequest } from "./cortex";

const execAsync = promisify(exec);

export type CapabilityTool =
  | "media_discover"
  | "media_control"
  | "app_open"
  | "screen_inspect"
  | "file_organize"
  | "file_write_code"
  | "math_eval"
  | "web_research"
  | "repeat_last"
  | "clarify"
  | "chat_passthrough";

export interface RoutingTrace {
  traceId: string;
  requestId?: string;
  at: number;
  instruction: string;
  decision:
    | "reflex"
    | "screen_grounding"
    | "file_organize"
    | "media_control"
    | "compound_dag"
    | "calculator_task"
    | "research"
    | "code_write"
    | "repeat_last"
    | "passthrough";
  reachedSynapse: boolean;
  objectives: string[];
  completedObjectives: string[];
  failedObjectives: string[];
  unresolvedObjectives: string[];
  evidence: string[];
  tools: string[];
  apiCalls: number;
  verified: boolean;
  latencyMs: number;
  status: "ok" | "partial" | "error";
}

interface PlannedStep {
  id: string;
  tool: CapabilityTool;
  objective: string;
  input: string;
  dependsOn?: string[];
  targetPath?: string;
  language?: string;
  runAfter?: boolean;
}

const gTrace = globalThis as unknown as { __jarvisRoutingTraces?: RoutingTrace[] };
if (!gTrace.__jarvisRoutingTraces) gTrace.__jarvisRoutingTraces = [];

export function recordRoutingTrace(trace: RoutingTrace): void {
  gTrace.__jarvisRoutingTraces!.push(trace);
  if (gTrace.__jarvisRoutingTraces!.length > 120) gTrace.__jarvisRoutingTraces!.shift();
}

export function getRoutingTraces(): RoutingTrace[] {
  return [...(gTrace.__jarvisRoutingTraces ?? [])];
}

// ── Safe Deterministic Arithmetic Evaluator (zero eval) ─────────────────────

function safeEvalMath(exprRaw: string): number | null {
  // Support "X% of Y" natively inside expressions
  let s = exprRaw
    .replace(/,/g, "")
    .replace(/([\d.]+)\s*(?:%|percent)\s+of\s+([\d.]+)/gi, "($1/100*$2)")
    .replace(/(\d+(?:\.\d+)?)\s*%/g, "($1/100)")
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/\s+/g, "");

  if (!/^[0-9+\-*/().]+$/.test(s)) return null;

  let pos = 0;
  const parseExpr = (): number => {
    let v = parseTerm();
    while (pos < s.length && (s[pos] === "+" || s[pos] === "-")) {
      const op = s[pos++];
      const rhs = parseTerm();
      v = op === "+" ? v + rhs : v - rhs;
    }
    return v;
  };
  const parseTerm = (): number => {
    let v = parseFactor();
    while (pos < s.length && (s[pos] === "*" || s[pos] === "/")) {
      const op = s[pos++];
      const rhs = parseFactor();
      if (op === "/" && rhs === 0) throw new Error("Division by zero");
      v = op === "*" ? v * rhs : v / rhs;
    }
    return v;
  };
  const parseFactor = (): number => {
    if (s[pos] === "-") {
      pos++;
      return -parseFactor();
    }
    if (s[pos] === "+") {
      pos++;
      return parseFactor();
    }
    if (s[pos] === "(") {
      pos++;
      const v = parseExpr();
      if (s[pos] === ")") pos++;
      return v;
    }
    const start = pos;
    while (pos < s.length && /[0-9.]/.test(s[pos])) pos++;
    if (start === pos) throw new Error("Invalid number");
    return Number(s.slice(start, pos));
  };

  try {
    const out = parseExpr();
    if (pos !== s.length || !Number.isFinite(out)) return null;
    return Number(out.toFixed(10));
  } catch {
    return null;
  }
}

// ── Capability Implementations ──────────────────────────────────────────────

async function handleLiveScreenGrounding(prompt: string): Promise<{
  reply: string;
  tools: string[];
  apiCalls: number;
  verified: boolean;
}> {
  if (/\b(screen resolution|display resolution|current resolution)\b/i.test(prompt)) {
    const frame = await captureScreen().catch(() => null);
    if (frame && frame.width > 0 && frame.height > 0) {
      getWorldModel().recordVerifiedResult(`Resolution: ${frame.width}x${frame.height}`);
      return {
        reply: `Your current primary display resolution is ${frame.width}×${frame.height} pixels.`,
        tools: ["captureScreen"],
        apiCalls: 0,
        verified: true,
      };
    }
  }

  const tools: string[] = ["perceiveOnce", "win32.cjs"];
  let apiCalls = 0;

  const sample = await perceiveOnce({ force: true, withUia: true });
  const wm = getWorldModel();
  const snap = wm.snapshot();
  const fgTitle = snap.activeWindow?.value || "";
  const fgApp = snap.activeApp?.value || "";
  const uiEls = sample.elements ?? snap.uiElements?.value ?? [];
  if (uiEls.length) tools.push("uia.ts");

  let ocrText: string[] = [];
  if (sample.frame && uiEls.length < 8) {
    const ocr = await ocrElements(sample.frame, 8000).catch(() => []);
    if (ocr.length) {
      tools.push("ocr-helper.ps1");
      ocrText = ocr.slice(0, 30).map((e) => e.name);
    }
  }

  if (!fgTitle && !sample.frame && !uiEls.length) {
    return {
      reply: "I couldn't read your current screen right now (the desktop may be locked or isolated). Nothing was guessed.",
      tools,
      apiCalls,
      verified: false,
    };
  }

  const uiSummary = uiEls
    .slice(0, 25)
    .map((e) => `${e.type}:"${e.name}"`)
    .join(", ");
  const ocrSummary = ocrText.join(" | ");

  const orKey = process.env.OPENROUTER_API_KEY;
  if (sample.frame && orKey && orKey.trim()) {
    try {
      recordOutboundRequest();
      apiCalls += 1;
      tools.push("openrouter:nemotron-3-nano-omni:free");
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${orKey}` },
        body: JSON.stringify({
          model: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
          max_tokens: 240,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: `User asked: "${prompt}". Active window: "${fgTitle}" (${fgApp}). UIA controls: ${uiSummary || "none"}. OCR text: ${ocrSummary || "none"}. Describe ONLY what is genuinely visible on this screen right now in 2-3 concise sentences.`,
                },
                { type: "image_url", image_url: { url: `data:image/png;base64,${sample.frame.png}` } },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(12_000),
      });
      if (res.ok) {
        const j: any = await res.json();
        const ans = String(j?.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
        if (ans) {
          wm.recordReferencedDocument({ title: fgTitle, summary: ans });
          wm.recordVerifiedResult(`Screen observed: ${fgTitle}`);
          return { reply: ans, tools, apiCalls, verified: true };
        }
      }
    } catch {
      // Fall through to local grounded UIA+OCR summary
    }
  }

  const parts = [`You're looking at "${fgTitle || "Desktop"}" (${fgApp || "window"}).`];
  if (ocrSummary) parts.push(`Visible text: ${ocrSummary.slice(0, 260)}`);
  else if (uiSummary) parts.push(`Visible controls: ${uiSummary.slice(0, 260)}`);
  const reply = parts.join(" ");
  wm.recordReferencedDocument({ title: fgTitle, summary: reply });
  wm.recordVerifiedResult(`Screen observed locally: ${fgTitle}`);
  return { reply, tools, apiCalls, verified: Boolean(fgTitle || uiEls.length || ocrText.length) };
}

async function organizeFolderSafely(folderPath: string, openAfter = false): Promise<{
  ok: boolean;
  reply: string;
  movedCount: number;
  duplicates: string[];
}> {
  const cleanDir = folderPath.trim().replace(/^["']|["']$/g, "").replace(/[.,;!?]+$/, "");
  const st = await fs.stat(cleanDir).catch(() => null);
  if (!st || !st.isDirectory()) {
    return {
      ok: false,
      reply: `Folder not found: ${cleanDir}`,
      movedCount: 0,
      duplicates: [],
    };
  }

  const entries = await fs.readdir(cleanDir, { withFileTypes: true });
  const files = entries.filter((e) => e.isFile());
  const seenHash = new Map<string, string>();
  const duplicates: string[] = [];
  let movedCount = 0;

  const categoryOf = (ext: string) => {
    const e = ext.toLowerCase();
    if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"].includes(e)) return "Images";
    if ([".pdf", ".doc", ".docx", ".txt", ".md", ".rtf"].includes(e)) return "Documents";
    if ([".csv", ".xlsx", ".xls", ".tsv"].includes(e)) return "Spreadsheets";
    if ([".zip", ".rar", ".7z", ".tar", ".gz"].includes(e)) return "Archives";
    if ([".json", ".ts", ".js", ".py", ".html", ".css"].includes(e)) return "Code_Data";
    return "Other";
  };

  for (const f of files) {
    const src = path.join(cleanDir, f.name);
    const buf = await fs.readFile(src);
    const hash = crypto.createHash("sha256").update(buf).digest("hex");
    if (seenHash.has(hash)) {
      duplicates.push(`${f.name} (duplicate of ${seenHash.get(hash)})`);
    } else {
      seenHash.set(hash, f.name);
    }
    const cat = categoryOf(path.extname(f.name));
    const destDir = path.join(cleanDir, cat);
    await fs.mkdir(destDir, { recursive: true });
    let dest = path.join(destDir, f.name);
    if (await fs.stat(dest).catch(() => null)) {
      const parsed = path.parse(f.name);
      dest = path.join(destDir, `${parsed.name}_${Date.now()}${parsed.ext}`);
    }
    await fs.rename(src, dest);
    movedCount += 1;
  }

  if (openAfter) openPath(cleanDir);

  const dupeMsg = duplicates.length
    ? `Duplicates detected (preserved, nothing deleted): ${duplicates.join("; ")}.`
    : "No duplicate files found.";
  getWorldModel().recordVerifiedResult(`Organized ${movedCount} files in ${cleanDir}`);
  return {
    ok: true,
    reply: `Organized ${movedCount} files in ${cleanDir} into category folders (nothing deleted). ${dupeMsg}`,
    movedCount,
    duplicates,
  };
}

async function playYouTubeSearch(query: string): Promise<{ ok: boolean; reply: string }> {
  try {
    const { resolveYouTube } = await import("@/lib/youtube/search");
    const videos = await resolveYouTube(query, { max: 5, embeddableOnly: false });
    const v = videos[0];
    if (v) {
      await execAsync(`cmd.exe /c start "" "${v.url}"`).catch(() => {});
      getWorldModel().updateMedia({
        activeApp: "youtube",
        currentTitle: v.title,
        currentUrl: v.url,
        playbackState: "playing",
      });
      return {
        ok: true,
        reply: `Opened and playing "${v.title}" by ${v.channel} on YouTube (${v.url}).`,
      };
    }
  } catch {
    // Fallback to YouTube search URL
  }
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
  await execAsync(`cmd.exe /c start "" "${url}"`).catch(() => {});
  getWorldModel().updateMedia({
    activeApp: "youtube",
    currentTitle: query,
    currentUrl: url,
    playbackState: "playing",
  });
  return { ok: true, reply: `Opened YouTube search for "${query}".` };
}

async function controlActiveMedia(instruction: string): Promise<{ ok: boolean; reply: string; tools: string[] }> {
  const lower = instruction.toLowerCase();
  const wm = getWorldModel();
  const media = wm.getMediaContext();
  const ctx = await getDesktopContext();
  const browserWin = ctx?.windows.find((w) => /youtube|chrome|edge|firefox|comet|brave/i.test(w.title + " " + w.process));

  if (!browserWin && !/\b(previous|back)\b/i.test(lower)) {
    return {
      ok: false,
      reply: "No active browser or YouTube window was detected on your desktop, so I did not send blind media keys.",
      tools: ["getDesktopContext"],
    };
  }

  if (browserWin) {
    await focusWindow(browserWin.title).catch(() => null);
    await sleep(120);
  }

  const afterCtx = await getDesktopContext();
  const verifiedBrowser = afterCtx?.foregroundTitle || browserWin?.title || "browser";

  if (/\b(previous|go back)\b/i.test(lower)) {
    if (media.previousUrl) {
      await execAsync(`cmd.exe /c start "" "${media.previousUrl}"`).catch(() => {});
      wm.updateMedia({ currentTitle: media.previousTitle || "Previous video", currentUrl: media.previousUrl, playbackState: "playing" });
      return { ok: true, reply: `Returned to "${media.previousTitle || media.previousUrl}" in ${verifiedBrowser}.`, tools: ["worldModel", "browser"] };
    }
    keyChord("alt+left");
    return { ok: true, reply: `Navigated back in ${verifiedBrowser} (alt+left).`, tools: ["keyChord(alt+left)"] };
  }

  if (/\b(pause|stop)\b/i.test(lower)) {
    keyChord("k");
    wm.updateMedia({ playbackState: "paused" });
    return { ok: true, reply: `Paused "${media.currentTitle || verifiedBrowser}" (focused ${verifiedBrowser}, sent 'k').`, tools: ["getDesktopContext", "keyChord(k)"] };
  }
  if (/\b(resume|continue|play)\b/i.test(lower)) {
    keyChord("k");
    wm.updateMedia({ playbackState: "playing" });
    return { ok: true, reply: `Resumed "${media.currentTitle || verifiedBrowser}" (focused ${verifiedBrowser}, sent 'k').`, tools: ["getDesktopContext", "keyChord(k)"] };
  }
  if (/\b(skip|forward|ahead)\b/i.test(lower)) {
    for (let i = 0; i < 3; i++) {
      keyChord("l");
      await sleep(70);
    }
    return { ok: true, reply: `Skipped forward ~30s in ${verifiedBrowser}.`, tools: ["getDesktopContext", "keyChord(l x3)"] };
  }
  if (/\b(subtitle|caption)\b/i.test(lower)) {
    keyChord("c");
    return { ok: true, reply: `Toggled subtitles ('c') in ${verifiedBrowser}.`, tools: ["getDesktopContext", "keyChord(c)"] };
  }
  if (/\bfullscreen\b/i.test(lower)) {
    keyChord("f");
    return { ok: true, reply: `Toggled fullscreen ('f') in ${verifiedBrowser}.`, tools: ["getDesktopContext", "keyChord(f)"] };
  }
  return { ok: false, reply: `Focused ${verifiedBrowser}, but could not determine the exact media action.`, tools: ["getDesktopContext"] };
}

async function writeAndVerifyCodeSafe(
  goal: string,
  opts?: { targetPath?: string; language?: string; runAfter?: boolean }
): Promise<{ ok: boolean; reply: string; tools: string[]; apiCalls: number }> {
  const tools = ["fs.writeFile", "fs.readFile"];
  let apiCalls = 1;
  const draft = await callJsonLlm<{ filename: string; code: string; explanation: string; runCmd?: string }>({
    system:
      'Write a clean, complete, runnable source file for the user request. Return STRICT JSON: {"filename":"name.ext","code":"file contents","explanation":"1 sentence","runCmd":"optional command like python file.py"}',
    user: opts?.language ? `${goal}\nLanguage: ${opts.language}` : goal,
    maxTokens: 2500,
    label: "SafeCodeWriter",
    timeoutMs: 25_000,
  }).catch(() => null);

  if (!draft || typeof draft.code !== "string" || !draft.code.trim()) {
    return { ok: false, reply: llmFailureMessage("write the code"), tools, apiCalls };
  }

  const baseDir = await resolveWorkspaceDir(opts?.targetPath);
  const rawName = typeof draft.filename === "string" && draft.filename.trim() ? draft.filename : "script.py";
  const cleanName = rawName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const filePath = await uniquePath(baseDir, cleanName);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, draft.code, "utf8");
  const readBack = await fs.readFile(filePath, "utf8");
  const verified = readBack.trim() === draft.code.trim();

  // Open explicitly in an installed/running editor (never Windows OpenWith)
  let editorOpened = "none";
  const openedProc = await openInRunningEditor(filePath).catch(() => null);
  if (openedProc) {
    editorOpened = openedProc;
    tools.push(`editor:${openedProc}`);
  }
  if (editorOpened === "none") {
    const codeCli = await execAsync(`code --reuse-window "${filePath}"`, { timeout: 5000 }).then(() => true).catch(() => false);
    if (codeCli) {
      editorOpened = "vscode";
      tools.push("editor:vscode");
    }
  }

  let runOutput = "";
  if (opts?.runAfter && verified) {
    const ext = path.extname(filePath).toLowerCase();
    const cmd = ext === ".py" ? `python "${filePath}"` : ext === ".js" ? `node "${filePath}"` : "";
    if (cmd) {
      const r = await execAsync(cmd, { timeout: 8000 }).catch((e) => ({ stdout: "", stderr: String(e?.message || e) }));
      runOutput = (r.stdout || r.stderr || "").trim().slice(0, 240);
      tools.push("exec_verify");
    }
  }

  getWorldModel().recordReferencedDocument({ path: filePath, title: path.basename(filePath), summary: draft.explanation });
  getWorldModel().recordVerifiedResult(`Wrote ${readBack.length} chars to ${filePath}`);

  const reply = [
    `${draft.explanation || "Code written."} Verified ${readBack.length} chars on disk at ${filePath}.`,
    editorOpened !== "none" ? `Opened in ${editorOpened}.` : "Saved cleanly on disk (no running editor window needed).",
    runOutput ? `Run output: ${runOutput}` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return { ok: verified, reply, tools, apiCalls };
}

// ── Cortex Semantic Planner ─────────────────────────────────────────────────

async function planWithCortex(prompt: string): Promise<{
  steps: PlannedStep[];
  apiCalls: number;
  failedReason?: string;
}> {
  const wm = getWorldModel();
  const snap = wm.snapshot();
  const lastCalc = wm.getLastVerifiedCalculation();
  const media = wm.getMediaContext();
  const lastDoc = wm.getReferencedDocument();
  const lastTask = wm.getLastSemanticTask();

  const contextLines = [
    `ActiveWindow: "${snap.activeWindow?.value || "unknown"}" (${snap.activeApp?.value || "unknown"})`,
    lastCalc ? `LastVerifiedCalculation: ${lastCalc.expression} = ${lastCalc.value}` : "",
    media.currentTitle ? `MediaContext: app=${media.activeApp} title="${media.currentTitle}" state=${media.playbackState}` : "",
    lastDoc?.title ? `ReferencedDocument: "${lastDoc.title}" (${lastDoc.path || ""})` : "",
    lastTask?.instruction ? `LastSemanticTask: "${lastTask.instruction}" (${lastTask.decision})` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const system = `You are JARVIS Cortex, a semantic task planner. Convert the complete user instruction into an ordered, dependency-aware JSON plan using ONLY these tools:
- media_discover: search & play a video/music on YouTube (input: search query)
- media_control: pause, resume, skip forward, toggle subtitles, fullscreen, or go back in active browser/YouTube (input: action)
- app_open: open/focus a Windows app like Calculator, Notepad, Settings (input: app name)
- screen_inspect: inspect live screen, get screen resolution, or summarize/simplify what is on screen (input: user question)
- file_organize: organize files in a folder by type and flag duplicates without deleting (input: folder path; targetPath: folder path)
- file_write_code: write/save code to disk and open in editor (input: coding goal; language; targetPath; runAfter)
- math_eval: evaluate arithmetic deterministically. Use "{{stepId}}" or "{{prev}}" to reference a prior calculation's numeric result (input: pure arithmetic expression e.g. "15% of 42000" or "{{s1}} - 300" or "{{prev}} / 6")
- web_research: research a topic using web retrieval + synthesis (input: research query)
- repeat_last: repeat or safely check repeating the previous semantic task (input: user request)
- clarify: ask a concise clarifying question if target is genuinely ambiguous (input: question)
- chat_passthrough: ordinary conversation or general Q&A (input: prompt)

Rules:
- Cover EVERY objective in the user's request. Never drop a clause.
- Set "dependsOn": ["s1"] whenever a step uses "{{s1}}" or depends on an earlier step.
- Return STRICT JSON: {"steps":[{"id":"s1","tool":"...","objective":"short label","input":"plain string only, NEVER an object","dependsOn":[]}]}`;

  const res = await callJsonLlm<{ steps?: PlannedStep[] }>({
    system,
    user: `Context:\n${contextLines}\n\nUser instruction:\n${prompt}`,
    maxTokens: 550,
    label: "CortexSemanticPlanner",
    timeoutMs: 12_000,
  }).catch(() => null);

  if (!res || !Array.isArray(res.steps) || res.steps.length === 0) {
    return { steps: [], apiCalls: 1, failedReason: "Semantic planner unavailable or returned empty plan." };
  }

  return { steps: res.steps.slice(0, 8), apiCalls: 1 };
}

// ── Deterministic Fallback Plan (only when cloud planner is 429/unreachable) ─

function buildOfflineFallbackPlan(prompt: string): PlannedStep[] {
  const lower = prompt.toLowerCase();
  const dirMatch = prompt.match(/([A-Za-z]:\\[^\s"',;]+)/);
  if (dirMatch && /\b(organize|sort|duplicates?)\b/i.test(lower)) {
    return [{ id: "s1", tool: "file_organize", objective: `Organize ${dirMatch[1]}`, input: dirMatch[1], targetPath: dirMatch[1] }];
  }
  if (/\b(screen resolution|display resolution|what am i looking at|what'?s on (?:my|this) screen|what is currently open|what'?s happening on (?:my|this) screen)\b/i.test(lower)) {
    return [{ id: "s1", tool: "screen_inspect", objective: "Inspect live screen", input: prompt }];
  }
  const directMath = safeEvalMath(prompt.replace(/^(?:calculate|compute|what is)\s+/i, "").replace(/\s+divided\s+by\s+/gi, " / "));
  if (directMath !== null) {
    return [{ id: "s1", tool: "math_eval", objective: "Evaluate arithmetic", input: prompt }];
  }
  if (/^(?:repeat\s+that|do\s+the\s+same\s+thing\s+again)[.!?]*$/i.test(lower)) {
    return [{ id: "s1", tool: "repeat_last", objective: "Repeat last task", input: prompt }];
  }
  return [];
}

// ── Main Entry Point ────────────────────────────────────────────────────────

export async function routeWithSynapse(
  prompt: string,
  opts?: { requestId?: string }
): Promise<{
  handled: boolean;
  reply?: string;
  trace?: RoutingTrace;
}> {
  const t0 = performance.now();
  const traceId = `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const requestId = opts?.requestId || traceId;
  const clean = (prompt || "").trim();
  const redacted = redactSecrets(clean);
  const wm = getWorldModel();

  if (!clean) return { handled: false };

  // Step 1: Fast unambiguous low-risk local Reflex ONLY when single-step and non-contextual
  const looksCompound = /\b(and|then|while)\b/i.test(clean) && (clean.match(/\b(open|find|search|research|play|pause|resume|calculate|divide|multiply|add|subtract|organize|sort|write|create|summarize|compare|check|scroll)\b/gi)?.length ?? 0) >= 2;
  const hasPath = /[A-Za-z]:\\/.test(clean);
  const isContextualRef = /\b(that|previous|again|youtube|summarize|simpler|screen|resolution)\b/i.test(clean);

  if (!looksCompound && !hasPath && (!isContextualRef || /^(?:a little more|scroll more|keep scrolling)[.!?]*$/i.test(clean))) {
    const reflex = await tryReflex(clean);
    if (reflex.matched && reflex.reply) {
      recordLatency("reflex", reflex.latencyMs);
      const trace: RoutingTrace = {
        traceId,
        requestId,
        at: Date.now(),
        instruction: redacted.slice(0, 180),
        decision: "reflex",
        reachedSynapse: true,
        objectives: [reflex.action || "reflex"],
        completedObjectives: [reflex.action || "reflex"],
        failedObjectives: [],
        unresolvedObjectives: [],
        evidence: [reflex.reply],
        tools: ["reflex.ts"],
        apiCalls: 0,
        verified: reflex.ok ?? true,
        latencyMs: Number((performance.now() - t0).toFixed(2)),
        status: "ok",
      };
      recordRoutingTrace(trace);
      wm.recordSemanticTask({
        requestId,
        instruction: redacted,
        decision: "reflex",
        objectives: trace.objectives,
        targets: [],
        completed: trace.completedObjectives,
        failed: [],
        unresolved: [],
        evidence: trace.evidence,
        verified: trace.verified,
        at: Date.now(),
      });
      return { handled: true, reply: reflex.reply, trace };
    }
  }

  // Step 2: Cortex Semantic Planner
  const planned = await planWithCortex(clean);
  let steps = planned.steps;
  let apiCalls = planned.apiCalls;

  if (steps.length === 0) {
    steps = buildOfflineFallbackPlan(clean);
  }

  if (steps.length === 0 || (steps.length === 1 && steps[0].tool === "chat_passthrough")) {
    return { handled: false };
  }

  // Step 3: Execute planned DAG with dependency value passing & verification
  const tools = new Set<string>(["orchestrator.ts", "runTaskGraph"]);
  if (planned.steps.length > 0) tools.add("cortex_semantic_planner");

  const stepOutputs: Record<string, string> = {};
  const stepNumbers: Record<string, number> = {};
  const objectives = steps.map((s) => s.objective || `${s.tool}: ${s.input}`);
  const completedObjectives: string[] = [];
  const failedObjectives: string[] = [];
  const evidence: string[] = [];

  const dagNodes: DagNode[] = steps.map((s) => ({
    id: s.id,
    dependsOn: Array.isArray(s.dependsOn) && s.dependsOn.length ? s.dependsOn : undefined,
    run: async () => {
      const objLabel = s.objective || `${s.tool}: ${s.input}`;
      // Substitute {{stepId}} and {{prev}} from verified outputs/calculations
      const rawInput = s.input as unknown;
      let resolvedInput =
        typeof rawInput === "string"
          ? rawInput
          : rawInput && typeof rawInput === "object"
          ? String((rawInput as any).folderPath || (rawInput as any).path || (rawInput as any).query || (rawInput as any).expression || JSON.stringify(rawInput))
          : String(rawInput ?? "");
      resolvedInput = resolvedInput.replace(/\{\{([a-zA-Z0-9_-]+)\}\}/g, (_, ref: string) => {
        if (ref === "prev") {
          const prev = wm.getLastVerifiedCalculation();
          return prev ? String(prev.value) : "";
        }
        if (stepNumbers[ref] !== undefined) return String(stepNumbers[ref]);
        return stepOutputs[ref] || "";
      });

      let ok = true;
      let out = "";

      switch (s.tool) {
        case "media_discover": {
          tools.add("youtube_search");
          const r = await playYouTubeSearch(resolvedInput);
          ok = r.ok;
          out = r.reply;
          break;
        }
        case "media_control": {
          const r = await controlActiveMedia(resolvedInput);
          r.tools.forEach((t) => tools.add(t));
          ok = r.ok;
          out = r.reply;
          break;
        }
        case "app_open": {
          tools.add("reflex.ts");
          const r = await tryReflex(`open ${resolvedInput}`);
          ok = Boolean(r.matched && r.ok);
          out = r.reply || `Could not open "${resolvedInput}".`;
          break;
        }
        case "screen_inspect": {
          const r = await handleLiveScreenGrounding(resolvedInput || clean);
          r.tools.forEach((t) => tools.add(t));
          apiCalls += r.apiCalls;
          ok = r.verified;
          out = r.reply;
          break;
        }
        case "file_organize": {
          tools.add("fs_organize");
          const r = await organizeFolderSafely(s.targetPath || resolvedInput, /\bopen\b/i.test(clean));
          ok = r.ok;
          out = r.reply;
          break;
        }
        case "file_write_code": {
          const r = await writeAndVerifyCodeSafe(resolvedInput || clean, {
            targetPath: s.targetPath,
            language: s.language,
            runAfter: s.runAfter,
          });
          r.tools.forEach((t) => tools.add(t));
          apiCalls += r.apiCalls;
          ok = r.ok;
          out = r.reply;
          break;
        }
        case "math_eval": {
          tools.add("deterministic_math");
          const normExpr = resolvedInput.replace(/\s+divided\s+by\s+/gi, " / ").replace(/\s+multiplied\s+by\s+/gi, " * ");
          if (/\/\s*0(?:\.0+)?(?:\D|$)/.test(normExpr.replace(/\s+/g, ""))) {
            ok = true;
            out = "Division by zero is undefined.";
            break;
          }
          const val = safeEvalMath(normExpr);
          if (val !== null) {
            stepNumbers[s.id] = val;
            wm.recordVerifiedCalculation(normExpr, val, requestId);
            out = `${normExpr} = ${val}`;
            ok = true;
          } else {
            ok = false;
            out = `Could not evaluate arithmetic expression "${resolvedInput}".`;
          }
          break;
        }
        case "web_research": {
          let retrieved = "";
          try {
            const q = encodeURIComponent(resolvedInput.slice(0, 120));
            const ddg = await fetch(`https://api.duckduckgo.com/?q=${q}&format=json&no_html=1&skip_disambig=1`, {
              signal: AbortSignal.timeout(4500),
            });
            if (ddg.ok) {
              const j: any = await ddg.json();
              const topics = (j?.RelatedTopics || []).slice(0, 4).map((t: any) => t?.Text).filter(Boolean);
              if (j?.AbstractText) topics.unshift(j.AbstractText);
              if (topics.length) {
                tools.add("web_retrieval:ddg");
                retrieved = topics.join(" | ").slice(0, 900);
              }
            }
          } catch {
            // offline
          }
          apiCalls += 1;
          tools.add("fastJson:qwen3.8-27b");
          const res = await callJsonLlm<{ summary: string }>({
            system: 'Return STRICT JSON: {"summary":"concise factual answer grounded in retrieved sources if present"}',
            user: retrieved ? `${resolvedInput}\n\nRetrieved sources:\n${retrieved}` : resolvedInput,
            maxTokens: 350,
            label: "SemanticResearch",
          }).catch(() => null);
          out = res?.summary || retrieved || `Could not research "${resolvedInput}" right now.`;
          ok = Boolean(res?.summary || retrieved);
          break;
        }
        case "repeat_last": {
          const prev = wm.getLastSemanticTask();
          if (!prev) {
            out = "I don't have a previous semantic task in working memory to repeat yet.";
            ok = true;
          } else if (prev.decision === "file_organize" || /organize/i.test(prev.instruction)) {
            out = `Your last task organized files (${prev.instruction}). Repeating file moves could affect new files — please confirm the target folder.`;
            ok = true;
          } else {
            const replayed = await routeWithSynapse(prev.instruction, { requestId: `${requestId}_rep` });
            out = replayed.reply || `Could not repeat "${prev.instruction}".`;
            ok = Boolean(replayed.trace?.verified ?? replayed.handled);
          }
          break;
        }
        case "clarify": {
          out = resolvedInput || "Could you clarify which target you mean?";
          ok = true;
          break;
        }
        default: {
          ok = false;
          out = `Unsupported capability "${s.tool}".`;
        }
      }

      stepOutputs[s.id] = out;
      if (ok) {
        completedObjectives.push(objLabel);
        evidence.push(out);
      } else {
        failedObjectives.push(objLabel);
      }
      return out;
    },
  }));

  const dagResults = await runTaskGraph(dagNodes);
  const lines: string[] = [];
  for (const [, r] of dagResults.entries()) {
    lines.push(steps.length > 1 ? `• ${String(r.result ?? r.error ?? "")}` : String(r.result ?? r.error ?? ""));
  }

  const unresolvedObjectives = objectives.filter(
    (o) => !completedObjectives.includes(o) && !failedObjectives.includes(o)
  );
  const allVerified = failedObjectives.length === 0 && unresolvedObjectives.length === 0;
  const primaryTool = steps[0]?.tool;
  const decision: RoutingTrace["decision"] =
    steps.length > 1
      ? "compound_dag"
      : primaryTool === "screen_inspect"
      ? "screen_grounding"
      : primaryTool === "file_organize"
      ? "file_organize"
      : primaryTool === "media_control"
      ? "media_control"
      : primaryTool === "math_eval"
      ? "calculator_task"
      : primaryTool === "file_write_code"
      ? "code_write"
      : primaryTool === "web_research"
      ? "research"
      : primaryTool === "repeat_last"
      ? "repeat_last"
      : "compound_dag";

  const trace: RoutingTrace = {
    traceId,
    requestId,
    at: Date.now(),
    instruction: redacted.slice(0, 180),
    decision,
    reachedSynapse: true,
    objectives,
    completedObjectives,
    failedObjectives,
    unresolvedObjectives,
    evidence,
    tools: [...tools],
    apiCalls,
    verified: allVerified,
    latencyMs: Number((performance.now() - t0).toFixed(2)),
    status: allVerified ? "ok" : completedObjectives.length > 0 ? "partial" : "error",
  };
  recordRoutingTrace(trace);
  wm.recordSemanticTask({
    requestId,
    instruction: redacted,
    decision,
    objectives,
    targets: steps.map((s) => s.targetPath || s.input).filter(Boolean),
    completed: completedObjectives,
    failed: failedObjectives,
    unresolved: unresolvedObjectives,
    evidence,
    verified: allVerified,
    at: Date.now(),
  });

  return {
    handled: true,
    reply: lines.join("\n"),
    trace,
  };
}
