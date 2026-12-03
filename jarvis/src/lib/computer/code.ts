// Writing code into a REAL editor.
//
// The trick that makes this generic (no per-app automation scripts): JARVIS
// creates the file on disk in the user's own project folder, opens it with
// whatever application the OS associates with that extension, focuses that
// window, and then types the code as actual keystrokes. You watch the code
// appear, character by character, in the editor you already use.
//
// Saving is `ctrl+s` — the one shortcut every editor and text application on
// Windows understands. The result is then read back from disk, so "done" is a
// fact, not a claim. If the keystrokes could not be delivered, the file is
// written directly and the reply says so.

import os from "os";
import path from "path";
import fs from "fs/promises";
import { callJsonLlm, llmFailureMessage } from "@/lib/llm/fastJson";
import {
  IS_WINDOWS,
  captureScreen,
  clickAt,
  focusHwnd,
  focusWindow,
  getDesktopContext,
  keyChord,
  openFileVisibly,
  pasteDocument,
  runPwsh,
  sleep,
} from "./desktop";
import { describeScreen } from "./vision";
import { focusedElementInfo, largestEditable, listElements } from "./uia";

export interface CodeWriteResult {
  ok: boolean;
  /** What to tell the user. */
  reply: string;
  file?: string;
  language?: string;
  typed?: number;
  /** True when the file on disk matches the generated code. */
  verified?: boolean;
  /** True when keystrokes were used (vs. a direct disk write fallback). */
  visible?: boolean;
}

/** Beyond this the file is simply written; streaming it adds nothing. */
const MAX_TYPED = 60_000;

interface Draft {
  code: string;
  language: string;
  filename: string;
  explanation: string;
}

/** Ask the model for the code, the filename and a one-line note. */
async function draftCode(goal: string, requestedLang?: string): Promise<Draft | null> {
  const langHint = requestedLang ? `Language: ${requestedLang}.` : "Pick the language that fits the request.";
  const raw = await callJsonLlm<Record<string, unknown>>({
    system: `You are JARVIS writing code that will be TYPED into the user's real editor.
Return STRICT JSON only:
{"language":"python|javascript|typescript|html|css|java|cpp|sql|bash|...",
 "filename":"a safe file name with the right extension, e.g. two_sum.py",
 "code":"the complete file contents",
 "explanation":"one short sentence on what it does"}

Rules:
- Output a COMPLETE runnable file, plus brief comments where they help.
- No markdown fences, no "<filename>" header, no prose inside "code".
- Keep it focused: solve the problem the user described and nothing else.
- Plain ASCII quotes and characters only. No tabs — use spaces.
- Do not overwrite anything: pick a descriptive file name for a NEW file.`,
    user: `Request: ${goal}\n${langHint}`,
    // Large requests ("a full REST API with auth, validation and tests") need
    // room; a tight cap truncated the file mid-function and looked like a bug.
    maxTokens: 8000,
    temperature: 0.15,
    label: "CodeWriter",
    timeoutMs: 60_000,
  }).catch(() => null);
  if (!raw) return null;

  const code = typeof raw.code === "string" ? raw.code.replace(/^```[a-z]*\n?/i, "").replace(/```$/, "").trimEnd() : "";
  if (!code.trim()) return null;

  const language = (typeof raw.language === "string" ? raw.language : requestedLang ?? "").toLowerCase().trim();
  const filename = sanitizeFilename(
    typeof raw.filename === "string" ? raw.filename : "",
    language || "txt"
  );

  return {
    code,
    language: language || extOf(filename).replace(".", "") || "text",
    filename,
    explanation: typeof raw.explanation === "string" ? raw.explanation.trim() : "",
  };
}

function extOf(name: string): string {
  const m = name.match(/\.[a-z0-9]+$/i);
  return m ? m[0].toLowerCase() : "";
}

function sanitizeFilename(raw: string, fallbackExt: string): string {
  const ext = fallbackExt && !fallbackExt.includes(".") ? `.${fallbackExt.replace(/[^a-z0-9]/gi, "")}` : fallbackExt;
  let name = (raw || "").replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, "_").trim();
  name = path.basename(name);
  if (!name || name === "." || name === "..") name = `jarvis_snippet${ext || ".txt"}`;
  if (!extOf(name)) name += ext || ".txt";
  return name.slice(0, 96);
}

/**
 * Where should the new file live? In order of trust:
 *  1. a path the user actually said,
 *  2. JARVIS_CODE_DIR if configured,
 *  3. the folder the foreground editor was launched with (read from the real
 *     process command line — no per-app table),
 *  4. the user's Desktop.
 */
export async function resolveWorkspaceDir(explicit?: string): Promise<string> {
  if (explicit) {
    try {
      const expanded = explicit.replace(/^~/, os.homedir());
      const st = await fs.stat(expanded);
      if (st.isDirectory()) return expanded;
      if (st.isFile()) return path.dirname(expanded);
    } catch {
      // fall through
    }
  }

  if (process.env.JARVIS_CODE_DIR) {
    try {
      if ((await fs.stat(process.env.JARVIS_CODE_DIR)).isDirectory()) return process.env.JARVIS_CODE_DIR;
    } catch {
      // fall through
    }
  }

  const fromEditor = await editorWorkingDir();
  if (fromEditor) return fromEditor;

  return path.join(os.homedir(), "Desktop");
}

/**
 * Read the foreground editor's command line and take the first argument that is
 * an existing directory. This is how "my project" resolves without knowing
 * which editor the user runs.
 */
async function editorWorkingDir(): Promise<string | null> {
  if (!IS_WINDOWS) return null;
  const ctx = await getDesktopContext();
  if (!ctx?.foregroundProcess) return null;
  const proc = ctx.foregroundProcess.replace(/[^a-z0-9_.-]/gi, "");
  if (!proc) return null;

  const script = [
    `$p = Get-CimInstance Win32_Process -Filter "Name='${proc}.exe'" | Select-Object -First 1`,
    "if (-not $p) { Write-Output 'NONE'; exit 0 }",
    "Write-Output $p.CommandLine",
  ].join("\r\n");

  try {
    const cmdline = await runPwsh(script, 12_000);
    if (!cmdline || cmdline === "NONE") return null;
    // Quoted paths first, then bare tokens that look like paths.
    const quoted = [...cmdline.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const bare = cmdline.split(/\s+/).filter((t) => /[\\/]/.test(t) && !t.startsWith("-"));
    for (const candidate of [...quoted.slice(1), ...bare]) {
      try {
        if ((await fs.stat(candidate)).isDirectory()) return candidate;
      } catch {
        // not a directory
      }
    }
  } catch {
    // no WMI access
  }
  return null;
}

function normalize(s: string): string {
  return s
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

/**
 * Write code into a real editor, visibly.
 *
 * Steps: draft → create empty file → open it with its associated app → focus
 * that window → type → ctrl+s → read back. The read-back is the proof.
 */
export async function writeCodeToEditor(
  goal: string,
  opts?: { language?: string; path?: string; app?: string }
): Promise<CodeWriteResult> {
  if (!IS_WINDOWS) {
    return { ok: false, reply: "Typing into an editor is wired for Windows only right now." };
  }

  const startedAt = Date.now();
  // The whole run has a ceiling. Without one, a slow provider plus editor
  // retries could outlast the caller's patience and the reply never arrived.
  const budgetMs = Number(process.env.JARVIS_CODE_BUDGET_MS || 110_000);
  const remaining = () => budgetMs - (Date.now() - startedAt);

  const draft = await draftCode(goal, opts?.language);
  if (!draft) {
    return { ok: false, reply: llmFailureMessage("write the code") };
  }

  const dir = await resolveWorkspaceDir(opts?.path);
  const file = await uniquePath(dir, draft.filename);

  try {
    await fs.writeFile(file, "", "utf8");
  } catch (e: any) {
    return { ok: false, reply: `I can't create files in ${dir} (${e?.message || e}).`, file };
  }

  // Open it in the editor the user is already running; fall back to the OS
  // association only when no editor is on screen.
  // Open the file in an editor confirmed by OUTCOME: a candidate app only
  // counts if a window whose title contains this file's name appears. That is
  // what stops the editor guess from opening a music player instead.
  const opened = await openFileVisibly(file).catch(() => null);
  // No blind association fallback here: for a .py file Windows' default handler
  // is the Python launcher, which EXECUTES the script instead of showing it.
  // When no editor can be confirmed, the code is written to disk and the reply
  // says the editor could not be opened.

  const filename = path.basename(file);
  const stem = path.parse(filename).name;
  const titleHasDoc = (title: string) => {
    const t = title.toLowerCase();
    return t.includes(filename.toLowerCase()) || t.includes(stem.toLowerCase());
  };

  // The editor takes a moment to open the file, so poll rather than guess a
  // sleep. Wait specifically for the target file/stem to appear in the window
  // title — never match by folder name alone, which can focus a different tab.
  const deadline = Date.now() + 14_000;
  let focused = null as Awaited<ReturnType<typeof focusWindow>>;
  let inFront = false;
  let targetHwnd: number | undefined = opened?.hwnd;
  // The window that appeared because we opened the file. Preferred over any
  // title match: it is guaranteed to be the one holding this document.
  let openedTitle = opened?.title ?? "";

  while (Date.now() < deadline) {
    focused =
      (openedTitle ? await focusWindow(openedTitle, { exact: true }) : null) ??
      (await focusWindow(filename)) ??
      (await focusWindow(stem));
    if (!focused && Date.now() > deadline - 5_000) {
      if (opts?.app) focused = await focusWindow(opts.app);
      if (!focused && opened?.proc) focused = await focusWindow(opened.proc);
    }

    await sleep(400);
    const now = await getDesktopContext();
    inFront = Boolean(now && titleHasDoc(now.foregroundTitle));
    if (inFront) targetHwnd = now?.foregroundHwnd;
    if (process.env.JARVIS_COMPUTER_DEBUG) {
      console.log(
        `[computer/code] fresh="${openedTitle}" focused=${focused?.title ?? "-"} fg="${now?.foregroundTitle ?? ""}" hwnd=${targetHwnd ?? 0} inFront=${inFront}`
      );
    }
    if (inFront) break;
    await sleep(500);
  }

  let visible = false;
  let typed = 0;
  let verified = false;
  // Set when typing had to be abandoned; the reply explains this instead of
  // claiming the editor refused the code.
  let typingBlocked = "";

  const debug = Boolean(process.env.JARVIS_COMPUTER_DEBUG);

  /**
   * Is the document we created still the active tab in front?
   * Checks specifically for the document filename/stem in the foreground title.
   */
  const stillInFront = async (retry = true): Promise<boolean> => {
    const ctx = await getDesktopContext();
    if (ctx && titleHasDoc(ctx.foregroundTitle)) {
      return true;
    }
    if (!retry) return false;
    // Come back by handle first: a title match stops working the moment the
    // window's title changes, but the handle never does.
    for (let i = 0; i < 3; i++) {
      if (targetHwnd) await focusHwnd(targetHwnd).catch(() => null);
      await focusWindow(filename).catch(() => null);
      await focusWindow(stem).catch(() => null);
      await sleep(400);
      const again = await getDesktopContext();
      if (again && titleHasDoc(again.foregroundTitle)) {
        if (again.foregroundHwnd) targetHwnd = again.foregroundHwnd;
        return true;
      }
    }
    const again = await getDesktopContext();
    if (debug) {
      console.log(`[computer/code] not in front: "${again?.foregroundTitle ?? "(no context)"}"`);
    }
    return false;
  };

  // A fresh editor window can hold focus in its terminal, file tree or welcome
  // tab, so the caret sometimes has to be placed in the document. But a click
  // at a guessed point is exactly how a stray window covering that spot ends up
  // in front and gets the paste — so only click when the caret is NOT already
  // in a text control, and verify the click landed in our window.
  let docPoint: { x: number; y: number } | null = null;
  if (inFront) {
    const caret = await focusedElementInfo().catch(() => null);
    const inText = Boolean(caret && /^(Edit|Document|Text|Pane|Custom)$/i.test(caret.type));
    if (inText) {
      if (debug) {
        console.log(`[computer/code] caret already in "${caret?.name}" (${caret?.type}) — no click needed`);
      }
    } else {
      const frame = await captureScreen();
      if (frame) {
        let point = { x: frame.width * 0.55, y: frame.height * 0.5 };
        const elements = await listElements().catch(() => []);
        const area = largestEditable(elements, frame.width, frame.height);
        if (area) {
          point = { x: area.x + area.w / 2, y: area.y + area.h / 2 };
          if (debug) console.log(`[computer/code] focusing "${area.name || area.type}" from the UI tree`);
        }
        docPoint = point;
        clickAt(point.x, point.y);
        await sleep(300);
        const afterClick = await getDesktopContext();
        const clickLanded = Boolean(afterClick && titleHasDoc(afterClick.foregroundTitle));
        if (debug) {
          console.log(
            `[computer/code] editor focus click at ${Math.round(point.x)},${Math.round(point.y)} landed=${clickLanded} fg="${afterClick?.foregroundTitle ?? ""}"`
          );
        }
        // Something was covering the editor at that point: come straight back
        // by handle and let the paste use the caret the editor already has.
        if (!clickLanded) {
          if (targetHwnd) await focusHwnd(targetHwnd).catch(() => null);
          await sleep(300);
        }
      }
    }
  }

  const readBack = async (): Promise<string | null> => {
    try {
      return await fs.readFile(file, "utf8");
    } catch {
      return null;
    }
  };
  // Editors may reformat on paste/save (Prettier-style semicolons, trailing
  // commas, indentation, line endings). That is not corruption: if the code is
  // identical once whitespace and punctuation are ignored, nothing was lost,
  // duplicated or truncated. A dropped chunk still fails this check.
  const squash = (s: string) => normalize(s).replace(/[^a-z0-9]/gi, "").toLowerCase();
  const matches = (saved: string | null) =>
    Boolean(
      saved && (normalize(saved) === normalize(draft.code) || squash(saved) === squash(draft.code))
    );
  /** Save, then read the file. Retried: an editor that is still ingesting
   *  input silently ignores the first save, which looked like a lost file. */
  const saveAndCheck = async (tries = 3): Promise<string | null> => {
    let saved: string | null = null;
    for (let i = 0; i < tries; i++) {
      keyChord("ctrl+s");
      await sleep(1300);
      saved = await readBack();
      if (matches(saved)) return saved;
    }
    return saved;
  };

  /**
   * Put the whole draft into the open document.
   *
   * One guarded paste per attempt, preceded by ctrl+a so a retry REPLACES the
   * document instead of appending a second copy. Between attempts the window is
   * re-focused and the caret re-placed in the document — a lost focus is the
   * only thing this rail cannot survive, so it is retried rather than quitting
   * halfway through the file.
   */
  const deliver = async (): Promise<boolean> => {
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (remaining() < 12_000) {
        typingBlocked = "the time budget ran out before the file was in the editor";
        return false;
      }
      if (!(await stillInFront())) {
        // The document may no longer be the active tab. Re-opening it makes the
        // editor activate the existing tab rather than creating a second one.
        const reopened = await openFileVisibly(file).catch(() => null);
        if (!reopened) {
          typingBlocked = `the editor left the front before pasting (${draft.code.length} chars ready)`;
          return false;
        }
        targetHwnd = reopened.hwnd ?? targetHwnd;
        docPoint = null;
        await sleep(300);
        if (!(await stillInFront())) {
          typingBlocked = `the editor would not stay in front before pasting (${draft.code.length} chars ready)`;
          return false;
        }
      }
      if (docPoint) {
        clickAt(docPoint.x, docPoint.y);
        await sleep(260);
      }
      const res = await pasteDocument(draft.code, {
        titleMatch: filename,
        targetHwnd,
        timeoutMs: Math.max(8_000, Math.min(25_000, remaining() - 6_000)),
      });
      typed = Math.max(typed, res.pasted);
      if (!res.ok) {
        typingBlocked = res.reason || `pasting stopped at char ${res.pasted} of ${draft.code.length}`;
        if (debug) console.log(`[computer/code] paste attempt ${attempt} aborted: ${typingBlocked}`);
        continue;
      }
      visible = true;
      await sleep(350);
      const saved = await saveAndCheck(2);
      verified = matches(saved);
      if (debug) {
        console.log(
          `[computer/code] atomic paste ${attempt}: pasted=${res.pasted} saved=${saved?.length ?? "none"} draft=${draft.code.length} match=${verified}`
        );
      }
      if (verified) return true;
      typingBlocked = `the editor saved ${saved?.length ?? 0} chars instead of ${draft.code.length}`;
    }
    return false;
  };

  if (inFront && draft.code.length <= MAX_TYPED && remaining() > 15_000) {
    // Re-confirm the exact HWND right after clicking the editor surface.
    const fgCtx = await getDesktopContext();
    if (fgCtx && titleHasDoc(fgCtx.foregroundTitle) && fgCtx.foregroundHwnd) {
      targetHwnd = fgCtx.foregroundHwnd;
    }
    await deliver();
  } else if (inFront) {
    typingBlocked = "the file was too large to paste within the time budget";
  }

  // Last resort: the code is on disk either way, so the work is never lost.
  // The reply is explicit that this happened so "done" is never overstated.
  let wroteDirect = false;
  if (!verified) {
    try {
      await fs.writeFile(file, draft.code, "utf8");
      const check = await fs.readFile(file, "utf8");
      verified = normalize(check) === normalize(draft.code);
      wroteDirect = verified;
    } catch {
      // leave it; the reply below reports the failure honestly
    }
    visible = false;
  }

  // A look at the end is a nicety, not the proof — skip it when time is tight
  // rather than making the user wait on a slow provider.
  let look: string | null = null;
  if (remaining() > 20_000) {
    const frame = await captureScreen();
    look = frame
      ? await describeScreen(
          frame,
          `Is a code editor showing the file "${filename}"? Answer in one short sentence about what is visible.`
        ).catch(() => null)
      : null;
  }

  const how = visible
    ? "I put it straight into the file in front of you (one paste, so no half-written file) and saved it."
    : wroteDirect
      ? `I wrote the file directly instead of typing it${typingBlocked ? ` — ${typingBlocked}` : " — the editor window wouldn't come to the front"}. Nothing was typed into the wrong window.`
      : `The file is on disk but I could not confirm what the editor saved${typingBlocked ? ` (${typingBlocked})` : ""}.`;

  const reply = [
    `${draft.explanation || "Done."} ${how}`,
    `File: ${file}`,
    look ? `On screen: ${look}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  return {
    ok: verified,
    reply,
    file,
    language: draft.language,
    typed,
    verified,
    visible,
  };
}

/** `foo.py` exists → `foo_2.py`. Never overwrite a file the user already has. */
export async function uniquePath(dir: string, filename: string): Promise<string> {
  const ext = extOf(filename);
  const stem = filename.slice(0, filename.length - ext.length) || "snippet";
  let candidate = path.join(dir, filename);
  for (let i = 2; i < 50; i++) {
    try {
      await fs.access(candidate);
      candidate = path.join(dir, `${stem}_${i}${ext}`);
    } catch {
      return candidate;
    }
  }
  return path.join(dir, `${stem}_${Date.now()}${ext}`);
}
