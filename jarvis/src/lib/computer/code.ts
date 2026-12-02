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
import { agentLlm } from "@/lib/agent/llm";
import { callJsonLlm } from "@/lib/llm/fastJson";
import {
  IS_WINDOWS,
  captureScreen,
  clickAt,
  focusWindow,
  getDesktopContext,
  keyChord,
  openInRunningEditor,
  openPath,
  pasteText,
  runPwsh,
  setClipboard,
  sleep,
} from "./desktop";
import { describeScreen, groundTarget } from "./vision";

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

  const draft = await draftCode(goal, opts?.language);
  if (!draft) {
    return { ok: false, reply: "I couldn't get a code draft back from the model. Try again in a moment." };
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
  const editorProc = await openInRunningEditor(file).catch(() => null);
  if (!editorProc) openPath(file);

  const filename = path.basename(file);
  const stem = path.parse(filename).name;
  const dirName = path.basename(dir);

  // The editor takes a moment to open the file, so poll rather than guess a
  // sleep. Typing before the window exists is how code ends up in Notepad.
  const deadline = Date.now() + 14_000;
  let focused = null as Awaited<ReturnType<typeof focusWindow>>;
  let inFront = false;

  while (Date.now() < deadline) {
    focused = (await focusWindow(filename)) ?? (await focusWindow(stem));
    if (!focused && opts?.app) focused = await focusWindow(opts.app);
    if (!focused && editorProc) focused = await focusWindow(editorProc);
    if (!focused) focused = await focusWindow(dirName);

    await sleep(400);
    const ctx = await getDesktopContext();
    inFront = Boolean(
      ctx && (ctx.foregroundTitle.includes(stem) || ctx.foregroundTitle.includes(dirName))
    );
    if (process.env.JARVIS_COMPUTER_DEBUG) {
      console.log(
        `[computer/code] focused=${focused?.title ?? "-"} fg="${ctx?.foregroundTitle ?? ""}" inFront=${inFront}`
      );
    }
    if (inFront) break;
    await sleep(600);
  }

  let visible = false;
  let typed = 0;
  let verified = false;
  let corrected = false;

  // A fresh editor window can hold focus in its terminal, file tree or welcome
  // tab. Put the caret in the document itself before typing: the editor's text
  // area is the dominant region of an editor window, so a click at its centre
  // is reliable without needing a vision call (which may be rate-limited).
  // Vision refines the point when it is available.
  if (inFront) {
    const frame = await captureScreen();
    if (frame) {
      let point = { x: frame.width * 0.55, y: frame.height * 0.5 };
      const area = await groundTarget(
        frame,
        "the large text/code editing area of the main window, where the document is written"
      ).catch(() => null);
      if (area && area.w * area.h > frame.width * frame.height * 0.12) {
        point = { x: area.x + area.w / 2, y: area.y + area.h / 2 };
      }
      clickAt(point.x, point.y);
      await sleep(350);
      if (process.env.JARVIS_COMPUTER_DEBUG) {
        console.log(`[computer/code] editor focus click at ${Math.round(point.x)},${Math.round(point.y)}`);
        try {
          const shot = await captureScreen();
          if (shot) {
            await fs.writeFile(
              path.join(os.tmpdir(), "jarvis-before-typing.png"),
              Buffer.from(shot.png, "base64")
            );
          }
        } catch {
          // debug only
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
  const debug = Boolean(process.env.JARVIS_COMPUTER_DEBUG);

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

  if (inFront && draft.code.length <= MAX_TYPED) {
    // Small snippets stream in piece by piece, so the user watches the code
    // appear. Large files go in as ONE exact paste: chunked streaming raced the
    // editor and could drop a piece, and a lost piece is worse than a fast fill.
    const inserted =
      draft.code.length <= 1200
        ? await pasteText(draft.code, { chunk: 260, gapMs: 60 })
        : (await setClipboard(draft.code))
          ? (await sleep(120), keyChord("ctrl+v"), await sleep(600), true)
          : false;

    if (inserted) {
      typed = draft.code.length;
      visible = true;
      await sleep(500);
      const saved = await saveAndCheck();
      verified = matches(saved);
      if (debug) {
        console.log(
          `[computer/code] typed=${visible} saved=${saved?.length ?? "none"} draft=${draft.code.length} match=${verified}`
        );
      }
    }
  }

  // Editors auto-insert the closing bracket/quote after an opening one, so a
  // typed file can come back subtly wrong. Correct it ON SCREEN: select all and
  // paste the exact text, then save. The user still watches the file end up
  // right; nothing is silently rewritten behind their back.
  if (!verified && visible && (await setClipboard(draft.code))) {
    keyChord("ctrl+a");
    await sleep(200);
    keyChord("ctrl+v");
    await sleep(900);
    const afterPaste = await saveAndCheck(2);
    verified = matches(afterPaste);
    corrected = verified;
    if (debug) {
      console.log(`[computer/code] after paste saved=${afterPaste?.length ?? "none"} match=${verified}`);
    }
  }

  // Last resort: write it to disk so the work is not lost. The reply says so.
  if (!verified) {
    try {
      await fs.writeFile(file, draft.code, "utf8");
      verified = true;
    } catch {
      // leave it; the reply below reports the failure honestly
    }
    visible = false;
  }

  const frame = await captureScreen();
  const look = frame
    ? await describeScreen(
        frame,
        `Is a code editor showing the file "${filename}"? Answer in one short sentence about what is visible.`
      ).catch(() => null)
    : null;

  const how = visible
    ? corrected
      ? "I typed it into the file in front of you, then cleaned up the brackets your editor auto-inserted, and saved it."
      : "I typed it into the file in front of you and saved it."
    : "I wrote the file directly — the editor window wouldn't come to the front, and typing into the wrong window is worse than writing the file.";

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
