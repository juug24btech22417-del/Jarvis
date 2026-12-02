// The Windows desktop layer for computer control.
//
// Everything here is generic: screen capture, foreground-window facts, focusing
// whatever window the user named, typing unicode into the focused window, and
// painting a click-through highlight ring. Nothing in this file knows about a
// specific app — callers pass what the user said.
//
// Why PowerShell + the native input module instead of a new dependency:
// capture and window management already work this way elsewhere in JARVIS, and
// `lib/os/input.cjs` is real SendInput keyboard/mouse — the same rail the air
// mouse and phone trackpad use.

import { spawn } from "child_process";
import os from "os";
import path from "path";
import fs from "fs/promises";
import { callJsonLlm } from "@/lib/llm/fastJson";

export const IS_WINDOWS = process.platform === "win32";

const POWERSHELL = "powershell";

async function writeTempScript(name: string, body: string): Promise<string> {
  const file = path.join(os.tmpdir(), `${name}_${Date.now()}_${Math.random().toString(36).slice(2)}.ps1`);
  await fs.writeFile(file, body, "utf8");
  return file;
}

/** Run a PowerShell script file and resolve with its stdout. Never throws. */
function runPwshFile(file: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      POWERSHELL,
      ["-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, ...args],
      { windowsHide: true }
    );
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`powershell timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d.toString()));
    child.stderr.on("data", (d) => (err += d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", () => {
      clearTimeout(timer);
      if (!out.trim() && err.trim()) reject(new Error(err.trim().slice(0, 400)));
      else resolve(out.trim());
    });
  });
}

/** Run an inline PowerShell script (written to a temp file so `$vars` survive). */
export async function runPwsh(body: string, timeoutMs = 20000): Promise<string> {
  const file = await writeTempScript("jarvis_ps", body);
  try {
    return await runPwshFile(file, [], timeoutMs);
  } finally {
    fs.unlink(file).catch(() => {});
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ── Screen capture ──────────────────────────────────────────────────────────

export interface ScreenFrame {
  /** PNG, base64, no data-URI prefix. */
  png: string;
  width: number;
  height: number;
}

/**
 * Capture the primary display as PNG. Returns null when the desktop cannot be
 * captured (locked session, secure desktop) instead of throwing.
 */
export async function captureScreen(): Promise<ScreenFrame | null> {
  if (!IS_WINDOWS) return null;
  const script = [
    "Add-Type -AssemblyName System.Windows.Forms, System.Drawing",
    "$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds",
    "$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height",
    "$g = [System.Drawing.Graphics]::FromImage($bmp)",
    "try { $g.CopyFromScreen($b.X, $b.Y, 0, 0, $bmp.Size) } catch { Write-Output 'CAPTURE_FAILED'; exit 0 }",
    "$ms = New-Object System.IO.MemoryStream",
    "$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)",
    "$b64 = [Convert]::ToBase64String($ms.ToArray())",
    "$bmp.Dispose(); $g.Dispose(); $ms.Dispose()",
    "Write-Output \"$($b.Width)|$($b.Height)|$b64\"",
  ].join("\r\n");

  try {
    const out = await runPwsh(script, 20000);
    if (!out || out.includes("CAPTURE_FAILED")) return null;
    const [w, h, b64] = out.split("|");
    if (!b64 || b64.length < 1000) return null;
    return { png: b64, width: Number(w), height: Number(h) };
  } catch {
    return null;
  }
}

// ── Windows ─────────────────────────────────────────────────────────────────

export interface DesktopWindow {
  process: string;
  title: string;
}

export interface DesktopContext {
  foregroundTitle: string;
  foregroundProcess: string;
  windows: DesktopWindow[];
}

function parseContextJson(raw: string): DesktopContext | null {
  try {
    const j = JSON.parse(raw) as {
      fgTitle?: string;
      fgProcess?: string;
      windows?: Array<{ ProcessName?: string; MainWindowTitle?: string }>;
    };
    return {
      foregroundTitle: j.fgTitle ?? "",
      foregroundProcess: j.fgProcess ?? "",
      windows: (j.windows ?? []).map((w) => ({
        process: w.ProcessName ?? "",
        title: w.MainWindowTitle ?? "",
      })),
    };
  } catch {
    return null;
  }
}

/** Foreground window + every window with a title. */
export async function getDesktopContext(): Promise<DesktopContext | null> {
  if (!IS_WINDOWS) return null;
  const script = [
    "Add-Type @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "using System.Text;",
    "public class JWin {",
    '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
    '  [DllImport("user32.dll", SetLastError=true)] public static extern int GetWindowText(IntPtr h, StringBuilder t, int c);',
    '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);',
    "}",
    "'@",
    "$fg = [JWin]::GetForegroundWindow()",
    "$sb = New-Object System.Text.StringBuilder 512",
    "[JWin]::GetWindowText($fg, $sb, 512) | Out-Null",
    "$fgTitle = $sb.ToString()",
    "$procId = 0",
    "[JWin]::GetWindowThreadProcessId($fg, [ref]$procId) | Out-Null",
    "$fgProc = if ($procId -gt 0) { (Get-Process -Id $procId -ErrorAction SilentlyContinue).ProcessName } else { '' }",
    "$wins = Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object -First 25 ProcessName, MainWindowTitle",
    "@{ fgTitle = $fgTitle; fgProcess = $fgProc; windows = @($wins) } | ConvertTo-Json -Compress -Depth 3",
  ].join("\r\n");

  try {
    const out = await runPwsh(script, 15000);
    return parseContextJson(out);
  } catch {
    return null;
  }
}

/**
 * Bring a window to the front. `match` is whatever the user said ("vs code") or
 * a window title fragment; process name is tried too. Returns the window it
 * actually focused, or null.
 */
export async function focusWindow(match: string): Promise<DesktopWindow | null> {
  if (!IS_WINDOWS || !match.trim()) return null;
  const safe = match.replace(/["'`]/g, "").slice(0, 80);
  const script = [
    "Add-Type @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public class JFoc {",
    '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);',
    '  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c);',
    '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);',
    '  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);',
    '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
    '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);',
    '  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);',
    "}",
    "'@",
    `$m = '${safe}'`,
    "$p = Get-Process | Where-Object { $_.MainWindowTitle -ne '' -and ($_.MainWindowTitle -like \"*$m*\" -or $_.ProcessName -like \"*$m*\") } | Select-Object -First 1",
    "if (-not $p) { Write-Output 'NOTFOUND'; exit 0 }",
    "$h = $p.MainWindowHandle",
    "if ([JFoc]::IsIconic($h)) { [JFoc]::ShowWindowAsync($h, 9) | Out-Null; Start-Sleep -Milliseconds 220 }",
    "[JFoc]::BringWindowToTop($h) | Out-Null",
    "[JFoc]::SetForegroundWindow($h) | Out-Null",
    // Windows blocks a background process from stealing focus. AppActivate is
    // allowed, and AttachThreadInput defeats the foreground lock when it isn't.
    "try { $ws = New-Object -ComObject WScript.Shell; $ws.AppActivate($p.Id) | Out-Null } catch { }",
    "Start-Sleep -Milliseconds 150",
    "if ([JFoc]::GetForegroundWindow() -ne $h) {",
    "  $tmp1 = 0; $tmp2 = 0",
    "  $fgThread = [JFoc]::GetWindowThreadProcessId([JFoc]::GetForegroundWindow(), [ref]$tmp1)",
    "  $tgThread = [JFoc]::GetWindowThreadProcessId($h, [ref]$tmp2)",
    "  [JFoc]::AttachThreadInput($fgThread, $tgThread, $true) | Out-Null",
    "  [JFoc]::SetForegroundWindow($h) | Out-Null",
    "  [JFoc]::AttachThreadInput($fgThread, $tgThread, $false) | Out-Null",
    "}",
    "Start-Sleep -Milliseconds 260",
    "@{ process = $p.ProcessName; title = $p.MainWindowTitle } | ConvertTo-Json -Compress",
  ].join("\r\n");

  try {
    const out = await runPwsh(script, 15000);
    if (!out || out.includes("NOTFOUND")) return null;
    const j = JSON.parse(out) as { process?: string; title?: string };
    return { process: j.process ?? "", title: j.title ?? "" };
  } catch {
    return null;
  }
}

// ── Input ───────────────────────────────────────────────────────────────────

type InputModule = {
  moveMouse: (x: number, y: number) => { x: number; y: number };
  clickMouse: (button?: string) => { clicked: string };
  keyChord: (keys: string) => { keys: string };
  typeText: (text: string) => { chars: number };
};

let inputMod: InputModule | null = null;
function input(): InputModule {
  if (!inputMod) inputMod = require("@/lib/os/input.cjs") as InputModule;
  return inputMod;
}

/** The native module caps one call at 1000 chars; code needs chunks. */
export async function typeText(text: string, opts?: { chunk?: number; gapMs?: number }): Promise<number> {
  if (!IS_WINDOWS) throw new Error("Typing is only wired for Windows here");
  const chunk = Math.min(opts?.chunk ?? 900, 950);
  const gap = opts?.gapMs ?? 25;
  const s = String(text ?? "");
  let typed = 0;
  for (let i = 0; i < s.length; i += chunk) {
    typed += input().typeText(s.slice(i, i + chunk)).chars;
    if (i + chunk < s.length) await sleep(gap);
  }
  return typed;
}

export function keyChord(keys: string) {
  return input().keyChord(keys);
}

/**
 * Put text into the focused window as a stream of real pastes.
 *
 * SendInput unicode typing is ignored by Electron apps and gets mangled by
 * editors that auto-insert brackets; a chunked paste is exact, works in every
 * text surface, and still appears progressively so the user watches it land.
 * Returns false when the paste rail could not run at all.
 */
export async function pasteText(
  text: string,
  opts?: { chunk?: number; gapMs?: number }
): Promise<boolean> {
  if (!IS_WINDOWS || !text.length) return false;
  const payload = path.join(
    os.tmpdir(),
    `jarvis_paste_${Date.now()}_${Math.random().toString(36).slice(2)}.txt`
  );
  try {
    await fs.writeFile(payload, text, "utf8");
    const script = path.join(process.cwd(), "scripts", "paste-text.ps1");
    const out = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        POWERSHELL,
        [
          "-NonInteractive",
          "-ExecutionPolicy", "Bypass",
          "-File", script,
          "-File", payload,
          "-Chunk", String(opts?.chunk ?? 260),
          "-GapMs", String(opts?.gapMs ?? 70),
        ],
        { windowsHide: true }
      );
      let stdout = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("paste timed out"));
      }, 120_000);
      child.stdout.on("data", (d) => (stdout += d.toString()));
      child.on("close", () => {
        clearTimeout(timer);
        resolve(stdout);
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
    return out.includes("PASTED");
  } catch {
    return false;
  } finally {
    fs.unlink(payload).catch(() => {});
  }
}

export function clickAt(x: number, y: number) {
  input().moveMouse(Math.round(x), Math.round(y));
  return input().clickMouse("left");
}

/** Put text on the clipboard (used for exact, auto-pair-proof insertion). */
export async function setClipboard(text: string): Promise<boolean> {
  if (!IS_WINDOWS) return false;
  // The payload goes into a .txt file, never a .ps1 — it is data, not a script.
  const file = path.join(os.tmpdir(), `jarvis_clip_${Date.now()}_${Math.random().toString(36).slice(2)}.txt`);
  try {
    await fs.writeFile(file, text, "utf8");
    const script = [
      `$t = Get-Content -Raw -LiteralPath '${file.replace(/'/g, "''")}'`,
      "Set-Clipboard -Value $t",
      "Write-Output 'OK'",
    ].join("\r\n");
    const out = await runPwsh(script, 10_000);
    return out.includes("OK");
  } catch {
    return false;
  } finally {
    fs.unlink(file).catch(() => {});
  }
}

/**
 * Open a file in the code editor the user is ALREADY running.
 *
 * File associations are not dependable — on this very machine `.ts` belongs to
 * Windows Media Player, so `start file.ts` opens nothing useful. Instead we
 * look at the live window list, let the model say which of those apps is a code
 * editor, and launch that app's real executable with the file. No app table.
 *
 * Returns the process it used, or null when nothing on screen looked like one.
 */
/**
 * Common editor executables, used only when the model can't answer. This is a
 * discovery hint, not a workflow: the app still comes from what is running.
 */
const EDITOR_HINTS = [
  "Code", "code", "notepad++", "Notepad++", "notepad", "Notepad",
  "sublime_text", "idea64", "webstorm64", "pycharm64", "zed", "Zed",
  "nvim-qt", "emacs", "gedit", "kate", "TextPad", "wordpad", "write",
];

let cachedEditor: string | null = null;

/** Which running app is a code editor? Model first, running windows second. */
export async function findEditorProcess(): Promise<string | null> {
  if (cachedEditor) return cachedEditor;
  const ctx = await getDesktopContext();
  if (!ctx || !ctx.windows.length) return null;

  const list = ctx.windows
    .slice(0, 25)
    .map((w) => `- ${w.process}: ${w.title}`)
    .join("\n");

  const raw = await callJsonLlm<Record<string, unknown>>({
    system: `You pick which of the user's RUNNING applications is a code/text editor suitable for opening a source file.
Return STRICT JSON only: {"process":"exe name with no .exe, or \"\" if none"}
Choose an editor (VS Code, Sublime, Notepad++, IntelliJ, Neovim, Emacs, Zed, Notepad, WordPad, …) only when one is clearly running. Never pick a browser, terminal, chat app or media player.`,
    user: `Running windows:\n${list}`,
    maxTokens: 80,
    temperature: 0,
    label: "EditorPicker",
    timeoutMs: 6000,
  }).catch(() => null);

  let proc = typeof raw?.process === "string" ? raw.process.replace(/\.exe$/i, "").replace(/[^a-z0-9_. -]/gi, "").trim() : "";
  if (process.env.JARVIS_COMPUTER_DEBUG) console.log(`[desktop] editor pick (model) → "${proc}"`);

  // Model unavailable or unsure (quota, outage): fall back to what is visibly
  // running. This is discovery from the live window list, not a fixed app rule.
  if (!proc || !ctx.windows.some((w) => w.process.toLowerCase() === proc.toLowerCase())) {
    const running = ctx.windows.map((w) => w.process.toLowerCase());
    proc = EDITOR_HINTS.find((h) => running.includes(h.toLowerCase())) ?? "";
    if (process.env.JARVIS_COMPUTER_DEBUG) console.log(`[desktop] editor pick (running) → "${proc}"`);
  }

  if (!proc) return null;
  cachedEditor = proc;
  return proc;
}

/** Kept for callers that open a file and want the editor decision too. */
export async function openInRunningEditor(file: string): Promise<string | null> {
  if (!IS_WINDOWS) return null;
  const proc = await findEditorProcess();
  if (!proc) return null;

  const exe = await runPwsh(
    `$p = Get-Process -Name '${proc}' -ErrorAction SilentlyContinue | Select-Object -First 1\nif ($p) { Write-Output $p.Path } else { Write-Output 'NONE' }`,
    10_000
  ).catch(() => "NONE");
  if (process.env.JARVIS_COMPUTER_DEBUG) console.log(`[desktop] editor exe → "${exe}"`);
  if (!exe || exe === "NONE" || !exe.toLowerCase().endsWith(".exe")) {
    cachedEditor = null;
    return null;
  }
  const child = spawn(exe, [file], { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  return proc;
}

/** Open a file with whatever app the OS associates with its extension. */
export function openPath(target: string): void {
  const child = spawn("cmd", ["/c", "start", "", target], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
}

// ── Highlight overlay ───────────────────────────────────────────────────────

/**
 * Draw a click-through ring around a real screen rectangle that removes itself.
 * Fire-and-forget: the caller is mid-conversation, not waiting on WPF.
 */
export function highlightRect(
  rect: { x: number; y: number; w: number; h: number },
  label = "",
  ms = 4000,
  color = "#8DE3FF"
): void {
  if (!IS_WINDOWS) return;
  const script = path.join(process.cwd(), "scripts", "screen-highlight.ps1");
  const child = spawn(
    POWERSHELL,
    [
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      script,
      "-X", String(Math.max(0, Math.round(rect.x))),
      "-Y", String(Math.max(0, Math.round(rect.y))),
      "-W", String(Math.max(8, Math.round(rect.w))),
      "-H", String(Math.max(8, Math.round(rect.h))),
      "-Label", label.slice(0, 48),
      "-Ms", String(ms),
      "-Color", color,
    ],
    { detached: true, stdio: "ignore", windowsHide: true }
  );
  child.unref();
}
