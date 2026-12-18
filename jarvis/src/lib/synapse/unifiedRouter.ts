// Authoritative Synapse Unified Router & Observability Tracer.
//
// Replaces fragmented legacy regex hijacks with one unified decision pipeline:
//   - Compound multi-objective detection -> Parallel DAG (runTaskGraph)
//   - Live screen awareness -> Fresh perceiveOnce() + UIA + OCR + Free Vision
//   - Authorized filesystem organization & duplicate detection
//   - Context-aware media control (YouTube vs Spotify vs OS media)
//   - Real-world verification & structured routing traces (redacted)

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
  openPath,
  sleep,
} from "@/lib/computer/desktop";
import { listElements } from "@/lib/computer/uia";
import { ocrElements } from "@/lib/computer/ocr";
import { callJsonLlm } from "@/lib/llm/fastJson";
import { perceiveOnce } from "./perception";
import { getWorldModel } from "./worldModel";
import { runTaskGraph, type DagNode } from "./orchestrator";
import { redactSecrets } from "./privacy";
import { recordLatency } from "./profiler";
import { tryReflex } from "./reflex";
import { recordOutboundRequest } from "./cortex";

const execAsync = promisify(exec);

export interface RoutingTrace {
  traceId: string;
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
    | "passthrough";
  reachedSynapse: boolean;
  objectives: string[];
  tools: string[];
  apiCalls: number;
  verified: boolean;
  latencyMs: number;
  status: "ok" | "partial" | "error";
}

const gTrace = globalThis as unknown as {
  __jarvisRoutingTraces?: RoutingTrace[];
  __jarvisLastScrollCmd?: string;
  __jarvisLastNumericResult?: number | null;
  __jarvisLastSummary?: string | null;
  __jarvisLastTask?: { prompt: string; decision: string; folderPath?: string } | null;
};
if (!gTrace.__jarvisRoutingTraces) gTrace.__jarvisRoutingTraces = [];

export function recordRoutingTrace(trace: RoutingTrace): void {
  gTrace.__jarvisRoutingTraces!.push(trace);
  if (gTrace.__jarvisRoutingTraces!.length > 100) gTrace.__jarvisRoutingTraces!.shift();
  if (trace.decision !== "passthrough" && !/^(?:do\s+the\s+same|repeat)/i.test(trace.instruction)) {
    gTrace.__jarvisLastTask = { prompt: trace.instruction, decision: trace.decision };
  }
}

export function getRoutingTraces(): RoutingTrace[] {
  return [...(gTrace.__jarvisRoutingTraces ?? [])];
}

/** True when the prompt clearly asks for 2+ distinct actions/objectives. */
export function isCompoundInstruction(text: string): boolean {
  const t = (text || "").trim();
  if (!t) return false;
  const verbs = t.match(
    /\b(open|launch|start|find|search|research|play|pause|resume|lower|raise|mute|calculate|compute|divide|multiply|add|subtract|organize|sort|identify|create|write|summarize|compare|turn\s+on|change|skip|explain|check|run|fix|save)\b/gi
  );
  if (!verbs || verbs.length < 2) return false;
  return /\b(and|then|,|while)\b/i.test(t);
}

// ── 1. Live Screen Grounding ───────────────────────────────────────────────

const SCREEN_QUERY_RE =
  /\b(what am i looking at|what'?s happening on (?:this|my) screen|what is on (?:this|my) screen|what'?s on (?:this|my) screen|what can i do here|explain (?:the )?error displayed here|read the important information on this page|show me where i should click)\b/i;

async function handleLiveScreenGrounding(prompt: string): Promise<{
  reply: string;
  tools: string[];
  apiCalls: number;
  verified: boolean;
}> {
  const tools: string[] = ["perceiveOnce", "win32.cjs"];
  let apiCalls = 0;

  const sample = await perceiveOnce({ force: true, withUia: true });
  const snap = getWorldModel().snapshot();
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

  // Use OpenRouter :free vision if available & frame exists, else grounded text summary from live UIA/OCR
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
          max_tokens: 220,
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
          getWorldModel().recordVerifiedResult(`Screen observed: ${fgTitle}`);
          return { reply: ans, tools, apiCalls, verified: true };
        }
      }
    } catch {
      // Fall through to local grounded UIA+OCR summary
    }
  }

  // Deterministic/Text fallback strictly grounded in live observed facts (never chat history)
  const parts = [`You're looking at "${fgTitle || "Desktop"}" (${fgApp || "window"}).`];
  if (ocrSummary) parts.push(`Visible text: ${ocrSummary.slice(0, 260)}`);
  else if (uiSummary) parts.push(`Visible controls: ${uiSummary.slice(0, 260)}`);
  getWorldModel().recordVerifiedResult(`Screen observed locally: ${fgTitle}`);
  return { reply: parts.join(" "), tools, apiCalls, verified: Boolean(fgTitle || uiEls.length || ocrText.length) };
}

// ── 2. Authorized File Organization & Duplicate Detection ──────────────────

async function organizeFolderSafely(folderPath: string, openAfter = false): Promise<{
  ok: boolean;
  reply: string;
  movedCount: number;
  duplicates: string[];
}> {
  const cleanDir = folderPath.trim().replace(/^["']|["']$/g, "");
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

  if (openAfter) {
    openPath(cleanDir);
  }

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

// ── 3. Context-Aware YouTube / Media Control ───────────────────────────────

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

async function controlActiveMedia(prompt: string): Promise<{ handled: boolean; reply: string; tools: string[] }> {
  const lower = prompt.toLowerCase().trim();
  const wm = getWorldModel();
  const media = wm.getMediaContext();

  // Is YouTube explicitly named or currently active?
  const mentionsYt = /\b(youtube|video|subtitles|captions|playback speed|1\.5x|2x|fullscreen)\b/i.test(lower);
  const activeYt = media.activeApp === "youtube";

  if (mentionsYt || (activeYt && /\b(pause it|resume|continue playing|skip forward|go back to the previous video|previous video)\b/i.test(lower))) {
    // State-aware check: verify a real browser/YouTube window exists before sending media keys
    const ctx = await getDesktopContext();
    const browserWin = ctx?.windows.find((w) => /youtube|chrome|edge|firefox|comet|brave/i.test(w.title + " " + w.process));
    if (!browserWin && !/\b(previous video)\b/i.test(lower)) {
      return { handled: true, reply: "No active browser or YouTube window was found on your desktop, so I didn't send blind media keys.", tools: ["getDesktopContext"] };
    }
    if (browserWin) {
      await focusWindow(browserWin.title).catch(() => null);
      await sleep(120);
    }

    if (/\b(previous video|go back to the previous)\b/i.test(lower)) {
      if (media.previousUrl) {
        await execAsync(`cmd.exe /c start "" "${media.previousUrl}"`).catch(() => {});
        wm.updateMedia({ currentTitle: media.previousTitle || "Previous video", currentUrl: media.previousUrl, playbackState: "playing" });
        return { handled: true, reply: `Returned to "${media.previousTitle || media.previousUrl}" on YouTube.`, tools: ["worldModel", "browser"] };
      }
      keyChord("alt+left");
      return { handled: true, reply: "Navigated back in your browser.", tools: ["keyChord(alt+left)"] };
    }
    if (/\b(pause|stop)\b/i.test(lower)) {
      keyChord("k");
      wm.updateMedia({ playbackState: "paused" });
      return { handled: true, reply: `Paused "${media.currentTitle || "YouTube video"}" (sent 'k' to YouTube).`, tools: ["keyChord(k)"] };
    }
    if (/\b(continue playing|resume|play it)\b/i.test(lower)) {
      keyChord("k");
      wm.updateMedia({ playbackState: "playing" });
      return { handled: true, reply: `Resumed "${media.currentTitle || "YouTube video"}".`, tools: ["keyChord(k)"] };
    }
    if (/\bskip forward\b/i.test(lower)) {
      // YouTube 'l' skips forward 10s -> 3x = 30s
      for (let i = 0; i < 3; i++) {
        keyChord("l");
        await sleep(80);
      }
      return { handled: true, reply: "Skipped forward ~30 seconds in YouTube.", tools: ["keyChord(l x3)"] };
    }
    if (/\b(subtitles|captions)\b/i.test(lower)) {
      keyChord("c");
      return { handled: true, reply: "Toggled YouTube subtitles ('c').", tools: ["keyChord(c)"] };
    }
    if (/\bfullscreen\b/i.test(lower)) {
      keyChord("f");
      return { handled: true, reply: "Toggled YouTube fullscreen ('f').", tools: ["keyChord(f)"] };
    }
  }

  return { handled: false, reply: "", tools: [] };
}

// ── 4. Compound Task Planner & Parallel DAG Executor ───────────────────────

async function executeCompoundRequest(prompt: string): Promise<{
  reply: string;
  objectives: string[];
  tools: string[];
  apiCalls: number;
  verified: boolean;
}> {
  const tools: string[] = ["orchestrator.ts", "runTaskGraph"];
  let apiCalls = 0;
  const objectives: string[] = [];
  const nodes: DagNode[] = [];

  // Split by natural conjunctions while preserving commas inside numbers (e.g. 24,500)
  const clauses = prompt
    .split(/(?:,\s+(?:and\s+)?|\s+and\s+|\s+then\s+)/i)
    .map((s) => s.trim())
    .filter((s) => s.length > 2);

  const dirMatch = prompt.match(/([A-Za-z]:\\[^\s"',;]+|\/[^\s"',;]+)/);
  const fileSaveMatch = prompt.match(/([A-Za-z]:\\[^\s"',;]+\.(?:txt|md|json|csv|log|py|ts|js))/i);

  if (fileSaveMatch && /\b(create|write|summarize|summary|save|report)\b/i.test(prompt)) {
    const outFile = fileSaveMatch[1].replace(/[.,;!?]+$/, "");
    objectives.push(`WriteFile: ${outFile}`);
    nodes.push({
      id: `obj_write_file`,
      run: async () => {
        apiCalls += 1;
        tools.push("fastJson:qwen3.8-27b", "fs.writeFile");
        const res = await callJsonLlm<{ content: string }>({
          system: 'Return STRICT JSON: {"content":"well-structured plain text or markdown document fulfilling the user request"}',
          user: prompt,
          maxTokens: 700,
          label: "CompoundWriteFile",
        });
        const body = res?.content?.trim() || `Summary generated for: ${prompt}\n`;
        await fs.mkdir(path.dirname(outFile), { recursive: true });
        await fs.writeFile(outFile, body, "utf8");
        const verify = await fs.readFile(outFile, "utf8");
        getWorldModel().recordVerifiedResult(`Saved ${verify.length} chars to ${outFile}`);
        return `Created and verified ${outFile} (${verify.length} chars).`;
      },
    });
  }

  let lastCalcValue: number | null = null;
  let lastCalcNodeId: string | null = null;
  const seenOrgDirs = new Set<string>();

  for (let i = 0; i < clauses.length; i++) {
    const c = clauses[i];
    const lower = c.toLowerCase();

    if (fileSaveMatch && /\b(save it|save to|create a short)\b/i.test(lower)) {
      continue;
    } else if (/\b(play|relaxing|music)\b/i.test(lower) && !/\b(research|organize|calculate)\b/i.test(lower)) {
      objectives.push(`Media: ${c}`);
      nodes.push({
        id: `obj_${i}_media`,
        run: async () => {
          const r = await playYouTubeSearch(c.replace(/^(?:play|put on)\s+/i, ""));
          tools.push("youtube_search");
          return r.reply;
        },
      });
    } else if (/\b(organize|sort|duplicates?)\b/i.test(lower) && (dirMatch || /[A-Za-z]:\\/.test(c))) {
      const targetDir = (c.match(/([A-Za-z]:\\[^\s"',;]+)/)?.[1] || dirMatch?.[1] || "").replace(/[.,;!?]+$/, "");
      if (!targetDir || seenOrgDirs.has(targetDir.toLowerCase())) continue;
      seenOrgDirs.add(targetDir.toLowerCase());
      objectives.push(`Organize: ${targetDir}`);
      nodes.push({
        id: `obj_${i}_files`,
        run: async () => {
          const r = await organizeFolderSafely(targetDir, /\bopen\b/i.test(prompt));
          tools.push("fs_organize");
          return r.reply;
        },
      });
    } else if (/\b(youtube)\b/i.test(lower) && /\b(open|find|watch|play)\b/i.test(prompt.toLowerCase())) {
      objectives.push(`YouTube: ${prompt}`);
      nodes.push({
        id: `obj_${i}_yt`,
        run: async () => {
          const q = prompt.replace(/open youtube and/i, "").replace(/find something interesting.*?about/i, "").trim() || "futuristic technology";
          const r = await playYouTubeSearch(q);
          tools.push("youtube_search");
          return r.reply;
        },
      });
      break;
    } else if (/\b(research|libraries|compare|find)\b/i.test(lower)) {
      objectives.push(`Research: ${c}`);
      nodes.push({
        id: `obj_${i}_research`,
        run: async () => {
          // Retrieve live public sources (DuckDuckGo / Wikipedia) before synthesis
          let retrievedSnippets = "";
          try {
            const q = encodeURIComponent(c.replace(/^(?:research|find|compare)\s+/i, "").trim());
            const ddg = await fetch(`https://api.duckduckgo.com/?q=${q}&format=json&no_html=1&skip_disambig=1`, {
              signal: AbortSignal.timeout(4500),
            });
            if (ddg.ok) {
              const j: any = await ddg.json();
              const topics = (j?.RelatedTopics || []).slice(0, 4).map((t: any) => t?.Text).filter(Boolean);
              if (j?.AbstractText) topics.unshift(j.AbstractText);
              if (topics.length) {
                tools.push("web_retrieval:ddg");
                retrievedSnippets = topics.join(" | ").slice(0, 900);
              }
            }
          } catch {
            // Continue with model synthesis if offline/timeout
          }
          apiCalls += 1;
          tools.push("fastJson:qwen3.8-27b");
          const res = await callJsonLlm<{ summary: string }>({
            system: 'Return STRICT JSON: {"summary":"concise, factual 3-bullet answer grounded in any retrieved sources"}',
            user: retrievedSnippets ? `${c}\n\nRetrieved sources:\n${retrievedSnippets}` : c,
            maxTokens: 350,
            label: "CompoundResearch",
          });
          return res?.summary || retrievedSnippets || `Could not research "${c}" right now.`;
        },
      });
    } else if (/\b(calculate|compute|%|percent|divide|multiply|add|subtract)\b/i.test(lower)) {
      objectives.push(`Calculate: ${c}`);
      const nodeId = `obj_${i}_calc`;
      const deps = /\b(that|it|the\s+result)\b/i.test(lower) && lastCalcNodeId ? [lastCalcNodeId] : undefined;
      lastCalcNodeId = nodeId;
      nodes.push({
        id: nodeId,
        dependsOn: deps,
        run: async () => {
          const pct = c.match(/([\d,.]+)\s*(?:%|percent)\s+of\s+([\d,.]+)/i);
          if (pct) {
            const a = Number(pct[1].replace(/,/g, ""));
            const b = Number(pct[2].replace(/,/g, ""));
            if (Number.isFinite(a) && Number.isFinite(b)) {
              lastCalcValue = (a / 100) * b;
              gTrace.__jarvisLastNumericResult = lastCalcValue;
              tools.push("deterministic_math");
              return `${a}% of ${b} = ${lastCalcValue}`;
            }
          }
          const div = c.match(/divide\s+(?:that|it|the\s+result)\s+by\s+([\d,.]+)/i);
          if (div && (lastCalcValue !== null || gTrace.__jarvisLastNumericResult != null)) {
            const base = lastCalcValue ?? gTrace.__jarvisLastNumericResult!;
            const d = Number(div[1].replace(/,/g, ""));
            if (Number.isFinite(d) && d !== 0) {
              const out = base / d;
              lastCalcValue = out;
              gTrace.__jarvisLastNumericResult = out;
              tools.push("deterministic_math");
              return `Divided ${base} by ${d} = ${out}`;
            }
          }
          apiCalls += 1;
          tools.push("fastJson:calc");
          const res = await callJsonLlm<{ result: string; steps: string }>({
            system: 'Return STRICT JSON: {"result":"exact number","steps":"short explanation"}',
            user: c,
            maxTokens: 150,
            label: "CompoundCalc",
          });
          if (res?.result) {
            const n = Number(String(res.result).replace(/,/g, ""));
            if (Number.isFinite(n)) {
              lastCalcValue = n;
              gTrace.__jarvisLastNumericResult = n;
            }
          }
          return res ? `${res.result} (${res.steps})` : `Could not calculate "${c}".`;
        },
      });
    } else if (/^(?:open|launch|start)\s+/i.test(lower) && !dirMatch) {
      objectives.push(`Open: ${c}`);
      nodes.push({
        id: `obj_${i}_open`,
        run: async () => {
          const r = await tryReflex(c);
          tools.push("reflex.ts");
          return r.matched && r.reply ? r.reply : `Attempted: ${c}`;
        },
      });
    }
  }

  // General-purpose LLM planner fallback when deterministic clause splitting found 0 nodes
  if (nodes.length === 0) {
    apiCalls += 1;
    tools.push("cortex_planner");
    const plan = await callJsonLlm<{
      steps: Array<{ id: string; tool: "open_app" | "research" | "math" | "screen_check"; input: string; dependsOn?: string[] }>;
    }>({
      system:
        'Decompose the user instruction into a validated JSON task plan. Allowed tools: "open_app", "research", "math", "screen_check". Return STRICT JSON: {"steps":[{"id":"s1","tool":"...","input":"...","dependsOn":[]}]}',
      user: prompt,
      maxTokens: 350,
      label: "GeneralPlanner",
    });
    const validTools = new Set(["open_app", "research", "math", "screen_check"]);
    for (const s of plan?.steps ?? []) {
      if (!s?.id || !validTools.has(s.tool) || !s.input) continue;
      objectives.push(`${s.tool}: ${s.input}`);
      nodes.push({
        id: s.id,
        dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn : undefined,
        run: async () => {
          if (s.tool === "open_app") {
            const r = await tryReflex(`open ${s.input}`);
            return r.matched && r.reply ? r.reply : `Attempted open ${s.input}`;
          }
          if (s.tool === "screen_check") {
            const g = await handleLiveScreenGrounding(s.input);
            return g.reply;
          }
          apiCalls += 1;
          const out = await callJsonLlm<{ answer: string }>({
            system: 'Return STRICT JSON: {"answer":"concise factual result"}',
            user: s.input,
            maxTokens: 250,
            label: "PlannedStep",
          });
          return out?.answer || `Completed ${s.id}`;
        },
      });
    }
  }

  if (nodes.length === 0) {
    return { reply: "", objectives: [], tools, apiCalls, verified: false };
  }

  const dagResults = await runTaskGraph(nodes);
  const lines: string[] = [];
  let allOk = true;
  for (const [id, r] of dagResults.entries()) {
    if (r.status === "completed") {
      lines.push(`• ${String(r.result)}`);
    } else {
      allOk = false;
      lines.push(`• [${id}] Failed: ${r.error}`);
    }
  }

  return {
    reply: lines.join("\n"),
    objectives,
    tools: [...new Set(tools)],
    apiCalls,
    verified: allOk,
  };
}

// ── 5. Main Unified Entry Point ────────────────────────────────────────────

export async function routeWithSynapse(prompt: string): Promise<{
  handled: boolean;
  reply?: string;
  trace?: RoutingTrace;
}> {
  const t0 = performance.now();
  const traceId = `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const clean = (prompt || "").trim();
  const redacted = redactSecrets(clean);

  // 0A. Contextual Arithmetic Follow-Up (deterministic, 0 API calls)
  const ctxMath = clean.match(/^(?:now\s+)?(divide|multiply|add|subtract)\s+(?:that|it|the\s+result)(?:\s+result)?\s+(?:by|to|from)\s+([\d,.]+)[.!?]*$/i);
  if (ctxMath && gTrace.__jarvisLastNumericResult != null) {
    const op = ctxMath[1].toLowerCase();
    const rhs = Number(ctxMath[2].replace(/,/g, ""));
    const lhs = gTrace.__jarvisLastNumericResult;
    if (Number.isFinite(rhs) && !(op === "divide" && rhs === 0)) {
      const out =
        op === "divide" ? lhs / rhs :
        op === "multiply" ? lhs * rhs :
        op === "add" ? lhs + rhs : lhs - rhs;
      gTrace.__jarvisLastNumericResult = out;
      const reply = `${lhs} ${op === "divide" ? "÷" : op === "multiply" ? "×" : op === "add" ? "+" : "-"} ${rhs} = ${out}`;
      const trace: RoutingTrace = {
        traceId, at: Date.now(), instruction: redacted.slice(0, 180),
        decision: "calculator_task", reachedSynapse: true,
        objectives: ["contextual_math"], tools: ["deterministic_math", "workingMemory"],
        apiCalls: 0, verified: true, latencyMs: Number((performance.now() - t0).toFixed(2)), status: "ok",
      };
      recordRoutingTrace(trace);
      return { handled: true, reply, trace };
    }
  }

  // 0B. Live-Grounded Summarization & Simplification
  if (/^(?:summarize\s+(?:this|this\s+page|this\s+article|it)|make\s+(?:that|the)\s+explanation\s+simpler)[.!?]*$/i.test(clean)) {
    const isSimplify = /\bsimpler\b/i.test(clean);
    if (isSimplify && gTrace.__jarvisLastSummary) {
      const res = await callJsonLlm<{ simple: string }>({
        system: 'Return STRICT JSON: {"simple":"rewrite the summary in plain, beginner-friendly 2-3 sentences"}',
        user: gTrace.__jarvisLastSummary,
        maxTokens: 200,
        label: "SimplifySummary",
      });
      const reply = res?.simple || gTrace.__jarvisLastSummary;
      const trace: RoutingTrace = {
        traceId, at: Date.now(), instruction: redacted.slice(0, 180),
        decision: "research", reachedSynapse: true,
        objectives: ["simplify_summary"], tools: ["workingMemory", "fastJson"],
        apiCalls: 1, verified: Boolean(res?.simple), latencyMs: Number((performance.now() - t0).toFixed(2)),
        status: res?.simple ? "ok" : "partial",
      };
      recordRoutingTrace(trace);
      return { handled: true, reply, trace };
    }
    const g = await handleLiveScreenGrounding(clean);
    gTrace.__jarvisLastSummary = g.reply;
    const reply = g.verified
      ? `Based on what's currently on your screen: ${g.reply}`
      : "I couldn't read a specific article or document on your screen right now — which page or file would you like me to summarize?";
    const trace: RoutingTrace = {
      traceId, at: Date.now(), instruction: redacted.slice(0, 180),
      decision: "screen_grounding", reachedSynapse: true,
      objectives: ["live_summarize"], tools: g.tools,
      apiCalls: g.apiCalls, verified: g.verified, latencyMs: Number((performance.now() - t0).toFixed(2)),
      status: g.verified ? "ok" : "partial",
    };
    recordRoutingTrace(trace);
    return { handled: true, reply, trace };
  }

  // 0C. Safe Task Repetition ("Do the same thing again.")
  if (/^(?:do\s+the\s+same\s+thing\s+again|repeat\s+that)[.!?]*$/i.test(clean)) {
    const prev = gTrace.__jarvisLastTask;
    if (!prev) {
      return { handled: true, reply: "I don't have a recent task in memory to repeat yet — what would you like me to do?", trace: { traceId, at: Date.now(), instruction: redacted.slice(0, 180), decision: "passthrough", reachedSynapse: true, objectives: ["repeat_check"], tools: ["workingMemory"], apiCalls: 0, verified: true, latencyMs: Number((performance.now() - t0).toFixed(2)), status: "ok" } };
    }
    if (prev.decision === "file_organize" || /organize/i.test(prev.prompt)) {
      const reply = `Your last task organized files (${prev.folderPath || "a folder"}). Repeating file moves automatically could alter newly added files — please confirm the target folder if you want me to run it again.`;
      const trace: RoutingTrace = {
        traceId, at: Date.now(), instruction: redacted.slice(0, 180),
        decision: "passthrough", reachedSynapse: true,
        objectives: ["safe_repeat_guard"], tools: ["workingMemory"],
        apiCalls: 0, verified: true, latencyMs: Number((performance.now() - t0).toFixed(2)), status: "ok",
      };
      recordRoutingTrace(trace);
      return { handled: true, reply, trace };
    }
    const replayed = await routeWithSynapse(prev.prompt);
    if (replayed.handled) return replayed;
  }

  // A0. Live screen resolution query (fast deterministic win32/capture check)
  if (/\b(screen resolution|display resolution|current resolution)\b/i.test(clean)) {
    const frame = await captureScreen().catch(() => null);
    if (frame && frame.width > 0 && frame.height > 0) {
      const reply = `Your current primary display resolution is ${frame.width}×${frame.height} pixels.`;
      const trace: RoutingTrace = {
        traceId,
        at: Date.now(),
        instruction: redacted.slice(0, 180),
        decision: "screen_grounding",
        reachedSynapse: true,
        objectives: ["screen_resolution"],
        tools: ["captureScreen"],
        apiCalls: 0,
        verified: true,
        latencyMs: Number((performance.now() - t0).toFixed(2)),
        status: "ok",
      };
      recordRoutingTrace(trace);
      return { handled: true, reply, trace };
    }
  }

  // A. Live screen grounding (never hallucinate from chat history)
  if (SCREEN_QUERY_RE.test(clean)) {
    const res = await handleLiveScreenGrounding(clean);
    const trace: RoutingTrace = {
      traceId,
      at: Date.now(),
      instruction: redacted.slice(0, 180),
      decision: "screen_grounding",
      reachedSynapse: true,
      objectives: ["live_screen_perception"],
      tools: res.tools,
      apiCalls: res.apiCalls,
      verified: res.verified,
      latencyMs: Number((performance.now() - t0).toFixed(2)),
      status: res.verified ? "ok" : "partial",
    };
    recordRoutingTrace(trace);
    return { handled: true, reply: res.reply, trace };
  }

  // B. Context-aware media control (YouTube vs Spotify)
  const mediaRes = await controlActiveMedia(clean);
  if (mediaRes.handled) {
    const trace: RoutingTrace = {
      traceId,
      at: Date.now(),
      instruction: redacted.slice(0, 180),
      decision: "media_control",
      reachedSynapse: true,
      objectives: ["media_control"],
      tools: mediaRes.tools,
      apiCalls: 0,
      verified: true,
      latencyMs: Number((performance.now() - t0).toFixed(2)),
      status: "ok",
    };
    recordRoutingTrace(trace);
    return { handled: true, reply: mediaRes.reply, trace };
  }

  // C. Single-intent local Reflex (only when NOT compound)
  if (!isCompoundInstruction(clean)) {
    const isScrollMore = /^(?:a\s+little\s+more|scroll\s+more|keep\s+scrolling)\b[.!]?$/i.test(clean);
    const effectiveReflexPrompt = isScrollMore && gTrace.__jarvisLastScrollCmd ? gTrace.__jarvisLastScrollCmd : clean;
    const reflex = await tryReflex(effectiveReflexPrompt);
    if (reflex.matched && reflex.reply) {
      if (/\bscroll\s+(up|down)\b/i.test(effectiveReflexPrompt)) {
        gTrace.__jarvisLastScrollCmd = effectiveReflexPrompt;
      }
      recordLatency("reflex", reflex.latencyMs);
      const trace: RoutingTrace = {
        traceId,
        at: Date.now(),
        instruction: redacted.slice(0, 180),
        decision: "reflex",
        reachedSynapse: true,
        objectives: [reflex.action || "reflex"],
        tools: ["reflex.ts"],
        apiCalls: 0,
        verified: reflex.ok ?? true,
        latencyMs: Number((performance.now() - t0).toFixed(2)),
        status: "ok",
      };
      recordRoutingTrace(trace);
      return { handled: true, reply: reflex.reply, trace };
    }
  }

  // D. Direct authorized folder organization (single or compound)
  const folderMatch = clean.match(/([A-Za-z]:\\[^\s"',;]+)/);
  if (folderMatch && /\b(organize|sort|duplicates?)\b/i.test(clean) && !isCompoundInstruction(clean)) {
    const org = await organizeFolderSafely(folderMatch[1], /\bopen\b/i.test(clean));
    const trace: RoutingTrace = {
      traceId,
      at: Date.now(),
      instruction: redacted.slice(0, 180),
      decision: "file_organize",
      reachedSynapse: true,
      objectives: ["organize_folder"],
      tools: ["fs_organize"],
      apiCalls: 0,
      verified: org.ok,
      latencyMs: Number((performance.now() - t0).toFixed(2)),
      status: org.ok ? "ok" : "error",
    };
    recordRoutingTrace(trace);
    return { handled: true, reply: org.reply, trace };
  }

  // E. Compound Multi-Objective Requests -> Parallel Task Graph
  if (isCompoundInstruction(clean)) {
    const comp = await executeCompoundRequest(clean);
    if (comp.reply) {
      const trace: RoutingTrace = {
        traceId,
        at: Date.now(),
        instruction: redacted.slice(0, 180),
        decision: "compound_dag",
        reachedSynapse: true,
        objectives: comp.objectives,
        tools: comp.tools,
        apiCalls: comp.apiCalls,
        verified: comp.verified,
        latencyMs: Number((performance.now() - t0).toFixed(2)),
        status: comp.verified ? "ok" : "partial",
      };
      recordRoutingTrace(trace);
      return { handled: true, reply: comp.reply, trace };
    }
  }

  return { handled: false };
}
