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
  // Fast path: warm persistent Windows helper (no PowerShell spawn).
  try {
    const { getWinHelper } = await import("@/lib/synapse/winHelper");
    const res = await getWinHelper().request<{
      ok?: boolean;
      png?: string;
      width?: number;
      height?: number;
    }>("capture", {}, 8000);
    if (res?.ok && res.png && res.png.length > 1000 && res.width && res.height) {
      return { png: res.png, width: Number(res.width), height: Number(res.height) };
    }
  } catch {
    // fall through to PowerShell fallback
  }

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
  hwnd?: number;
}

export interface DesktopContext {
  foregroundTitle: string;
  foregroundProcess: string;
  foregroundHwnd?: number;
  windows: DesktopWindow[];
}

function parseContextJson(raw: string): DesktopContext | null {
  try {
    const j = JSON.parse(raw) as {
      fgTitle?: string;
      fgProcess?: string;
      fgHwnd?: number;
      windows?: Array<{ ProcessName?: string; MainWindowTitle?: string; MainWindowHandle?: number }>;
    };
    return {
      foregroundTitle: j.fgTitle ?? "",
      foregroundProcess: j.fgProcess ?? "",
      foregroundHwnd: typeof j.fgHwnd === "number" && j.fgHwnd > 0 ? j.fgHwnd : undefined,
      windows: (j.windows ?? []).map((w) => ({
        process: w.ProcessName ?? "",
        title: w.MainWindowTitle ?? "",
        hwnd: typeof w.MainWindowHandle === "number" && w.MainWindowHandle > 0 ? w.MainWindowHandle : undefined,
      })),
    };
  } catch {
    return null;
  }
}

type Win32Module = {
  getDesktopContextNative: (limit?: number) => DesktopContext;
  focusWindowNative: (match: string) => DesktopWindow | null;
  getWindowStateNative: (hwnd: number) => {
    hwnd: number;
    title: string;
    visible: boolean;
    minimized: boolean;
    maximized: boolean;
    dpi: number;
    rect: { x: number; y: number; w: number; h: number } | null;
  } | null;
  setWindowBoundsNative: (hwnd: number, x: number, y: number, w: number, h: number) => boolean;
  getDisplaysNative: () => Array<{
    primary: boolean;
    bounds: { x: number; y: number; w: number; h: number };
    workArea: { x: number; y: number; w: number; h: number };
  }>;
};

let win32Mod: Win32Module | null | false = null;
function win32(): Win32Module | null {
  if (win32Mod === false) return null;
  if (!win32Mod) {
    try {
      win32Mod = require("@/lib/os/win32.cjs") as Win32Module;
    } catch {
      win32Mod = false;
      return null;
    }
  }
  return win32Mod;
}

/** Foreground window + every window with a title. */
export async function getDesktopContext(): Promise<DesktopContext | null> {
  if (!IS_WINDOWS) return null;
  const native = win32();
  if (native) {
    try {
      const ctx = native.getDesktopContextNative(30);
      if (ctx && (ctx.windows.length > 0 || ctx.foregroundTitle || ctx.foregroundHwnd)) {
        return ctx;
      }
    } catch {
      // fall through to PowerShell fallback
    }
  }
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
    "$wins = Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object -First 25 ProcessName, MainWindowTitle, @{n='MainWindowHandle';e={[int64]$_.MainWindowHandle}}",
    "@{ fgTitle = $fgTitle; fgProcess = $fgProc; fgHwnd = [int64]$fg; windows = @($wins) } | ConvertTo-Json -Compress -Depth 3",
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
export async function focusWindow(
  match: string,
  opts?: { exact?: boolean }
): Promise<DesktopWindow | null> {
  if (!IS_WINDOWS || !match.trim()) return null;
  if (!opts?.exact) {
    const native = win32();
    if (native) {
      try {
        const hit = native.focusWindowNative(match);
        if (hit) {
          await sleep(140);
          return hit;
        }
      } catch {
        // fall through to PowerShell fallback
      }
    }
  }
  const safe = match.replace(/["'`]/g, "").slice(0, 120);
  const exact = opts?.exact ? "$true" : "$false";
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
    `$exact = ${exact}`,
    "$p = Get-Process | Where-Object { $_.MainWindowTitle -ne '' -and (($exact -and $_.MainWindowTitle -eq $m) -or (-not $exact -and ($_.MainWindowTitle -like \"*$m*\" -or $_.ProcessName -like \"*$m*\"))) } | Select-Object -First 1",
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
  doubleClickMouse: (button?: string) => { doubleClicked: string };
  dragMouse: (x1: number, y1: number, x2: number, y2: number, steps?: number) => { from: number[]; to: number[] };
  scrollWheel: (dy: number, dx?: number) => { dy: number; dx: number };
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

export interface GuardedPasteResult {
  ok: boolean;
  pasted: number;
  total: number;
  lostTo?: string;
  reason?: string;
}

/**
 * Stream text into a specific target window in one STA PowerShell process,
 * checking the foreground HWND + title (and UIA modal focus) before every
 * chunk. Eliminates per-chunk PowerShell spawn overhead and prevents typing
 * into the wrong window or tab.
 */
export async function pasteGuarded(
  text: string,
  opts: {
    titleMatch: string;
    targetHwnd?: number;
    chunk?: number;
    gapMs?: number;
    timeoutMs?: number;
  }
): Promise<GuardedPasteResult> {
  if (!IS_WINDOWS || !text.length) {
    return { ok: false, pasted: 0, total: text.length, reason: "empty text or unsupported OS" };
  }
  const payload = path.join(
    os.tmpdir(),
    `jarvis_paste_g_${Date.now()}_${Math.random().toString(36).slice(2)}.txt`
  );
  try {
    await fs.writeFile(payload, text, "utf8");
    const script = path.join(process.cwd(), "scripts", "paste-guarded.ps1");
    const args = [
      "-Sta",
      "-NonInteractive",
      "-ExecutionPolicy", "Bypass",
      "-File", script,
      "-File", payload,
      "-TitleMatch", opts.titleMatch,
      "-TargetHwnd", String(opts.targetHwnd ?? 0),
      "-Chunk", String(opts.chunk ?? 1200),
      "-GapMs", String(opts.gapMs ?? 85),
    ];
    const out = await new Promise<string>((resolve, reject) => {
      const child = spawn(POWERSHELL, args, { windowsHide: true });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("guarded paste timed out"));
      }, opts.timeoutMs ?? 90_000);
      child.stdout.on("data", (d) => (stdout += d.toString()));
      child.stderr.on("data", (d) => (stderr += d.toString()));
      child.on("close", () => {
        clearTimeout(timer);
        if (!stdout.trim() && stderr.trim()) reject(new Error(stderr.trim().slice(0, 300)));
        else resolve(stdout.trim());
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
    const lastLine = out.split(/\r?\n/).filter(Boolean).pop() ?? "";
    const parsed = JSON.parse(lastLine) as GuardedPasteResult;
    return parsed;
  } catch (e: any) {
    return {
      ok: false,
      pasted: 0,
      total: text.length,
      reason: e?.message || "guarded paste failed",
    };
  } finally {
    fs.unlink(payload).catch(() => {});
  }
}

export interface DocumentPasteResult {
  ok: boolean;
  pasted: number;
  total: number;
  title?: string;
  focused?: string;
  reason?: string;
}

/**
 * Insert a whole file into the focused document with ONE paste.
 *
 * The chunked rail had to re-check focus once per ~1k chars, so a long file
 * spent tens of seconds exposed to notifications and window switches. Here the
 * guard runs once, `ctrl+a` replaces whatever is in the document (a retry can
 * never duplicate code), and the entire text arrives in a single Ctrl+V.
 * Returns what actually happened, never a bare boolean, so the caller can put
 * the real reason in the reply.
 */
export async function pasteDocument(
  text: string,
  opts: { titleMatch: string; targetHwnd?: number; timeoutMs?: number }
): Promise<DocumentPasteResult> {
  if (!IS_WINDOWS || !text.length) {
    return { ok: false, pasted: 0, total: text.length, reason: "empty text or unsupported OS" };
  }
  const payload = path.join(
    os.tmpdir(),
    `jarvis_paste_doc_${Date.now()}_${Math.random().toString(36).slice(2)}.txt`
  );
  try {
    // Data goes in a .txt file, never a .ps1 — it is content, not a script.
    await fs.writeFile(payload, text, "utf8");
    const script = path.join(process.cwd(), "scripts", "paste-document.ps1");
    const args = [
      "-Sta",
      "-NonInteractive",
      "-ExecutionPolicy", "Bypass",
      "-File", script,
      "-File", payload,
      "-TitleMatch", opts.titleMatch,
      "-TargetHwnd", String(opts.targetHwnd ?? 0),
    ];
    const out = await new Promise<string>((resolve, reject) => {
      const child = spawn(POWERSHELL, args, { windowsHide: true });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("document paste timed out"));
      }, opts.timeoutMs ?? 20_000);
      child.stdout.on("data", (d) => (stdout += d.toString()));
      child.stderr.on("data", (d) => (stderr += d.toString()));
      child.on("close", () => {
        clearTimeout(timer);
        if (!stdout.trim() && stderr.trim()) reject(new Error(stderr.trim().slice(0, 300)));
        else resolve(stdout.trim());
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
    const lastLine = out.split(/\r?\n/).filter(Boolean).pop() ?? "";
    return JSON.parse(lastLine) as DocumentPasteResult;
  } catch (e: any) {
    return { ok: false, pasted: 0, total: text.length, reason: e?.message || "document paste failed" };
  } finally {
    fs.unlink(payload).catch(() => {});
  }
}

/**
 * Bring a specific window handle to the front.
 *
 * Focusing by title stops working the moment the title changes — which is
 * exactly what happens when another tab or window takes over. The handle does
 * not change, so this is the reliable way back.
 */
export async function focusHwnd(hwnd: number): Promise<string | null> {
  if (!IS_WINDOWS || !hwnd) return null;
  const script = [
    "Add-Type @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "using System.Text;",
    "public class JFocus {",
    '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);',
    '  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);',
    '  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c);',
    '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);',
    '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
    '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);',
    '  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);',
    '  [DllImport("user32.dll", CharSet=CharSet.Auto)] public static extern int GetWindowText(IntPtr h, StringBuilder t, int c);',
    "}",
    "'@",
    `$h = [IntPtr]::new(${Math.round(hwnd)})`,
    "if ([JFocus]::IsIconic($h)) { [JFocus]::ShowWindowAsync($h, 9) | Out-Null; Start-Sleep -Milliseconds 180 }",
    "[JFocus]::BringWindowToTop($h) | Out-Null",
    "[JFocus]::SetForegroundWindow($h) | Out-Null",
    "if ([JFocus]::GetForegroundWindow() -ne $h) {",
    "  $a = 0; $b = 0",
    "  $fgT = [JFocus]::GetWindowThreadProcessId([JFocus]::GetForegroundWindow(), [ref]$a)",
    "  $tgT = [JFocus]::GetWindowThreadProcessId($h, [ref]$b)",
    "  if ($fgT -ne 0 -and $tgT -ne 0) {",
    "    [JFocus]::AttachThreadInput($fgT, $tgT, $true) | Out-Null",
    "    [JFocus]::SetForegroundWindow($h) | Out-Null",
    "    [JFocus]::AttachThreadInput($fgT, $tgT, $false) | Out-Null",
    "  }",
    "}",
    "Start-Sleep -Milliseconds 200",
    "$sb = New-Object System.Text.StringBuilder 512",
    "[JFocus]::GetWindowText($h, $sb, 512) | Out-Null",
    "Write-Output $sb.ToString()",
  ].join("\r\n");
  const out = await runPwsh(script, 12_000).catch(() => "");
  return out ? out.split(/\r?\n/)[0] : null;
}

export function moveMouse(x: number, y: number) {
  input().moveMouse(Math.round(x), Math.round(y));
  return { x: Math.round(x), y: Math.round(y) };
}

export function clickAt(x: number, y: number) {
  input().moveMouse(Math.round(x), Math.round(y));
  return input().clickMouse("left");
}

export function doubleClickAt(x: number, y: number) {
  input().moveMouse(Math.round(x), Math.round(y));
  return input().doubleClickMouse("left");
}

export function dragAt(x1: number, y1: number, x2: number, y2: number, steps = 8) {
  return input().dragMouse(x1, y1, x2, y2, steps);
}

export function scrollAt(dy: number, dx = 0) {
  return input().scrollWheel(dy, dx);
}

export function getDisplays() {
  const native = win32();
  return native ? native.getDisplaysNative() : [];
}

export function getWindowState(hwnd: number) {
  const native = win32();
  return native ? native.getWindowStateNative(hwnd) : null;
}

/** Put text on the clipboard (used for exact, auto-pair-proof insertion). */
export async function setClipboard(text: string): Promise<boolean> {
  if (!IS_WINDOWS) return false;
  let previous: string | null = null;
  let ok = false;
  try {
    const { getWinHelper } = await import("@/lib/synapse/winHelper");
    const helper = getWinHelper();
    // Read the old text first so the action tape can put it back on undo.
    try {
      const prev = await helper.request<{ ok?: boolean; text?: string }>("clipboard_get", {}, 2000);
      if (prev?.ok && typeof prev.text === "string" && prev.text) previous = prev.text;
    } catch {
      // no readable clipboard text
    }
    const res = await helper.request<{ ok?: boolean }>("clipboard_set", { text }, 5000);
    if (res?.ok) ok = true;
  } catch {
    // fall through to PowerShell fallback
  }
  if (!ok) {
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
      ok = out.includes("OK");
    } catch {
      ok = false;
    } finally {
      fs.unlink(file).catch(() => {});
    }
  }
  if (ok) {
    void import("@/lib/actiontape/store")
      .then(({ appendEntry }) =>
        appendEntry({
          kind: "clipboard_set",
          label: "Overwrote the clipboard",
          target: text.slice(0, 120),
          undo:
            previous !== null
              ? { executor: "clipboard_restore", payload: { previous } }
              : undefined,
          source: "assistant",
        })
      )
      .catch(() => {});
  }
  return ok;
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
let cachedEditor: string | null = null;
let cachedEditorExe: string | null = null;

/**
 * Does the foreground window expose a large editable surface?
 *
 * This is how JARVIS recognises "an editor" without a list of editor names:
 * whatever is in front either publishes a big text/document control to Windows,
 * or it isn't one. Works for any app, including ones that didn't exist yet.
 */
export async function foregroundIsTextEditor(): Promise<boolean> {
  if (!IS_WINDOWS) return false;
  const script = [
    "Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes",
    "Add-Type @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public class JEd { [DllImport(\"user32.dll\")] public static extern bool SetProcessDPIAware();",
    "  [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); }",
    "'@",
    "[JEd]::SetProcessDPIAware() | Out-Null",
    "$h = [JEd]::GetForegroundWindow()",
    "if ($h -eq [IntPtr]::Zero) { Write-Output 'NO'; exit 0 }",
    "$root = [System.Windows.Automation.AutomationElement]::FromHandle($h)",
    "$cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)",
    "$docs = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)",
    "$big = $false",
    "foreach ($d in $docs) { try { $r = $d.Current.BoundingRectangle; if ($r.Width * $r.Height -gt 200000) { $big = $true; break } } catch { } }",
    "if (-not $big) {",
    "  $cond2 = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)",
    "  $edits = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond2)",
    "  foreach ($e in $edits) { try { $r = $e.Current.BoundingRectangle; if ($r.Width * $r.Height -gt 200000) { $big = $true; break } } catch { } }",
    "}",
    "if ($big) { Write-Output 'YES' } else { Write-Output 'NO' }",
  ].join("\r\n");
  try {
    return (await runPwsh(script, 12_000)).includes("YES");
  } catch {
    return false;
  }
}

/**
 * Does a window title look like it is showing a file?
 *
 * The cheapest honest evidence that an app is a file editor: Windows put the
 * document's name in its title bar. No list of application names — a title
 * like "task_manager_api.ts - Visual Studio Code" or "notes.txt - Notepad"
 * qualifies; "Spotify Premium" and "GitHub - someone@example.com - Chrome" do
 * not.
 */
export function fileLikeTitle(title: string): boolean {
  const parts = title.replace(/^[\u25CF\u2022*\s]+/, "").split(/\s+-\s+/);
  return parts.some((part) => {
    if (/@|https?:/i.test(part)) return false;
    const m = part.trim().match(/^[\w.\-()+ ]+\.([a-z0-9]{1,5})$/i);
    if (!m) return false;
    return !["com", "org", "net", "io", "gov", "uk", "co", "app", "dev"].includes(
      m[1].toLowerCase()
    );
  });
}

/** Ask the model which running app is an editor. Returns "" when unsure. */
async function pickEditorByModel(windows: DesktopWindow[]): Promise<string> {
  const list = windows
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
    timeoutMs: 9000,
  }).catch(() => null);

  return typeof raw?.process === "string"
    ? raw.process.replace(/\.exe$/i, "").replace(/[^a-z0-9_. -]/gi, "").trim()
    : "";
}

/**
 * Candidate apps that might open a source file, best evidence first.
 *
 * Ordering matters: when every model is rate-limited (common on free tiers) the
 * old fallback was "whatever is in front, if it has a big editable area" —
 * which picked Spotify and never opened an editor at all. A window already
 * showing a file name is stronger evidence, so it goes first; the model's
 * opinion is second; the editable-surface guess is last.
 */
export async function candidateEditors(): Promise<string[]> {
  if (cachedEditor) return [cachedEditor];
  const ctx = await getDesktopContext();
  if (!ctx) return [];
  const out: string[] = [];
  const push = (p?: string) => {
    const v = (p ?? "").trim();
    if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  };

  for (const w of ctx.windows) if (w.process && fileLikeTitle(w.title)) push(w.process);
  push(await pickEditorByModel(ctx.windows));
  if (await foregroundIsTextEditor()) push(ctx.foregroundProcess);
  return out.slice(0, 3);
}

/** Absolute path of a running process's executable. */
async function exePath(proc: string): Promise<string | null> {
  const safe = proc.replace(/[^a-z0-9_. -]/gi, "");
  if (!safe) return null;
  const exe = await runPwsh(
    `$p = Get-Process -Name '${safe}' -ErrorAction SilentlyContinue | Select-Object -First 1\r\nif ($p) { Write-Output $p.Path } else { Write-Output 'NONE' }`,
    8_000
  ).catch(() => "NONE");
  return exe && exe !== "NONE" && exe.toLowerCase().endsWith(".exe") ? exe : null;
}

/** Wait until a window's title contains this file name. */
async function waitForFileWindow(filename: string, timeoutMs: number): Promise<DesktopWindow | null> {
  const needle = filename.toLowerCase();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ctx = await getDesktopContext();
    const hit = ctx?.windows.find((w) => w.title.toLowerCase().includes(needle));
    if (hit) return hit;
    await sleep(500);
  }
  return null;
}

/**
 * Apps that Windows says can open this kind of file.
 *
 * The per-extension "Open with" list is maintained by the OS itself, so this
 * asks it instead of carrying a list of editors: for a `.ts` file it names the
 * editor the user installed, without JARVIS having to know any app names.
 * Script hosts and packaged-app ids are skipped — a Python launcher cannot hold
 * a document, and an AppX id cannot be launched with a file path.
 */
const SCRIPT_HOSTS = new Set([
  "py.exe",
  "python.exe",
  "pythonw.exe",
  "wscript.exe",
  "cscript.exe",
  "cmd.exe",
  "powershell.exe",
  "pwsh.exe",
  "node.exe",
]);

async function candidateEditorExes(ext: string): Promise<string[]> {
  const script = path.join(process.cwd(), "scripts", "editor-candidates.ps1");
  const exe = ext && ext.startsWith(".") ? ext : `.${ext || "txt"}`;
  let out = "";
  try {
    out = await new Promise<string>((resolve, reject) => {
      const child = spawn(
        POWERSHELL,
        ["-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Ext", exe],
        { windowsHide: true }
      );
      let stdout = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("candidate lookup timed out"));
      }, 15_000);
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
  } catch {
    return [];
  }

  // Rank by evidence, not by registry order. A cold IDE listed once can take
  // half a minute to show a window; an app already running, or listed by
  // Windows for several text formats, is a far better bet.
  const scores = new Map<string, { exe: string; score: number }>();
  for (const line of out.split(/\r?\n/)) {
    const [lineExt, name, cmd, running] = line.split("|");
    if (!lineExt || !name) continue;
    if (SCRIPT_HOSTS.has(name.toLowerCase())) continue;
    const quoted = cmd?.match(/"([^"]+\.exe)"/i);
    const bare = cmd?.match(/^\s*(\S+\.exe)/i);
    const resolved = (quoted?.[1] ?? bare?.[1] ?? "").trim();
    if (!resolved) continue;
    const key = resolved.toLowerCase();
    const entry = scores.get(key) ?? { exe: resolved, score: 0 };
    entry.score += 2; // listed for another text format
    if (lineExt.toLowerCase() === exe.toLowerCase()) entry.score += 3; // this extension
    if (running === "1") entry.score += 5; // already open: no cold start
    scores.set(key, entry);
  }

  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map((s) => s.exe);
}

/**
 * Open a file in a real editor, confirmed by outcome.
 *
 * Each candidate is launched with the file and accepted only if a window whose
 * title contains that file's name appears. An app that cannot hold the document
 * (a music player, a download in a browser) produces no such window, so it is
 * rejected and the next candidate is tried. The app that works is remembered,
 * so this costs nothing next time.
 */
export async function openFileVisibly(
  file: string
): Promise<{ proc: string; title: string; hwnd?: number } | null> {
  if (!IS_WINDOWS) return null;
  const filename = path.basename(file);
  const ext = path.extname(filename).toLowerCase();

  type Candidate = { proc?: string; exe: string };
  const attempt = async (
    candidates: Candidate[]
  ): Promise<{ proc: string; title: string; hwnd?: number } | null> => {
    if (process.env.JARVIS_COMPUTER_DEBUG) {
      console.log(
        `[desktop] editor candidates → ${candidates.map((c) => (c.proc ? `${c.proc}:${c.exe}` : c.exe)).join(", ") || "(none)"}`
      );
    }
    for (const candidate of candidates.slice(0, 4)) {
      try {
        const child = spawn(candidate.exe, [file], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        });
        child.unref();
      } catch {
        continue;
      }
      const win = await waitForFileWindow(filename, 8_000);
      if (!win) {
        if (process.env.JARVIS_COMPUTER_DEBUG) {
          console.log(`[desktop] "${candidate.exe}" did not open ${filename}; trying the next candidate`);
        }
        continue;
      }
      cachedEditorExe = candidate.exe;
      if (candidate.proc) cachedEditor = candidate.proc;
      if (process.env.JARVIS_COMPUTER_DEBUG) {
        console.log(`[desktop] "${candidate.exe}" opened ${filename} → "${win.title}"`);
      }
      await focusWindow(win.title, { exact: true }).catch(() => null);
      await sleep(400);
      const ctx = await getDesktopContext();
      const titleOk = Boolean(
        ctx && ctx.foregroundTitle.toLowerCase().includes(filename.toLowerCase())
      );
      return {
        proc: candidate.proc ?? path.basename(candidate.exe, ".exe"),
        title: titleOk ? ctx!.foregroundTitle : win.title,
        hwnd: titleOk ? ctx?.foregroundHwnd : win.hwnd,
      };
    }
    return null;
  };

  // Phase 1: what Windows says can open this file. No model, no screen guess,
  // so this works when every provider is rate-limited (which is most of the
  // time on free tiers) and when the foreground app happens to be a music player.
  const known: Candidate[] = [];
  const add = (c: Candidate) => {
    if (c.exe && !known.some((x) => x.exe.toLowerCase() === c.exe.toLowerCase())) known.push(c);
  };
  if (cachedEditorExe) add({ exe: cachedEditorExe, proc: cachedEditor ?? undefined });
  // The script covers the target extension plus the common text ones, so one
  // call yields both the exact match and the fallback, already ranked.
  for (const exe of await candidateEditorExes(ext)) add({ exe });
  const fromRegistry = await attempt(known);
  if (fromRegistry) return fromRegistry;

  // Phase 2: apps that are visibly showing a file right now, plus the model's
  // opinion when a provider answers. Only consulted when the registry list
  // produced nothing, so the usual path costs no model call at all.
  const running: Candidate[] = [];
  for (const proc of await candidateEditors()) {
    const exe = await exePath(proc);
    if (exe) running.push({ proc, exe });
  }
  return attempt(running);
}

/** Older callers: open the file where possible, report which app was used. */
export async function openInRunningEditor(file: string): Promise<string | null> {
  const opened = await openFileVisibly(file);
  return opened?.proc ?? null;
}

/**
 * Start an application by the name the user said.
 *
 * Windows already knows where installed apps live, so this asks the Start menu
 * (App Paths / AppsFolder) instead of carrying an app table. Returns what it
 * actually launched, or null when Windows has no such app.
 */
export async function launchApp(name: string): Promise<string | null> {
  if (!IS_WINDOWS) return null;
  const safe = name.replace(/["'`$]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!safe) return null;

  const script = [
    `$n = '${safe}'`,
    // Exact name first, then the closest prefix, so "zoom" reaches "Zoom Workplace".
    "$apps = Get-StartApps | Where-Object { $_.Name -eq $n }",
    "if (-not $apps) { $apps = Get-StartApps | Where-Object { $_.Name -like \"$n*\" } } ",
    "if (-not $apps) { $apps = Get-StartApps | Where-Object { $_.Name -like \"*$n*\" } } ",
    "if (-not $apps) { Write-Output 'NONE'; exit 0 }",
    "$a = $apps | Select-Object -First 1",
    "try { Start-Process \"shell:AppsFolder\\$($a.AppID)\" } catch { }",
    "Start-Sleep -Milliseconds 400",
    "Write-Output $a.Name",
  ].join("\r\n");

  try {
    const out = (await runPwsh(script, 15_000)).trim();
    if (out && out !== "NONE") return out.split(/\r?\n/)[0];
  } catch {
    // fall through to the PATH/App Paths attempt
  }

  // Not in the Start menu: let Windows resolve it from App Paths / PATH.
  try {
    const child = spawn("cmd", ["/c", "start", "", safe], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    await sleep(800);
    const ctx = await getDesktopContext();
    if (ctx?.windows.some((w) => w.process.toLowerCase().includes(safe.toLowerCase().split(" ")[0]))) {
      return safe;
    }
  } catch {
    // nothing opened
  }
  return null;
}

/**
 * Wait for a window that was not on screen before `before` was taken.
 *
 * Used right after opening a URL: the browser's process name is unknown to the
 * caller (any browser could be the default), but the window that appeared is
 * exactly the one that must come to the front before the screen is read.
 */
export async function waitForNewWindow(
  before: DesktopWindow[],
  timeoutMs = 15_000
): Promise<DesktopWindow | null> {
  const seen = new Set(before.map((w) => `${w.process}|${w.title}`.toLowerCase()));
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ctx = await getDesktopContext();
    const fresh = ctx?.windows.find(
      (w) => w.title.trim() && !seen.has(`${w.process}|${w.title}`.toLowerCase())
    );
    if (fresh) return fresh;
    await sleep(600);
  }
  return null;
}

/**
 * Wait until a window whose title or process matches `fragment` exists.
 * Used after launching something, so the next screenshot actually contains it.
 */
export async function waitForWindow(
  fragment: string,
  timeoutMs = 15_000
): Promise<DesktopWindow | null> {
  const needle = fragment.toLowerCase().replace(/\.exe$/, "").trim();
  if (!needle) return null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ctx = await getDesktopContext();
    const hit = ctx?.windows.find(
      (w) =>
        w.title.toLowerCase().includes(needle) ||
        w.process.toLowerCase().includes(needle)
    );
    if (hit) return hit;
    await sleep(700);
  }
  return null;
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
  // Deliberately NOT detached: on Windows a child created detached with hidden
  // stdio never shows its GUI window — the ring silently painted nowhere.
  // Verified by screenshot: magenta WinForms window visible without detached,
  // invisible with it. unref() is enough to let the parent move on.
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
    { stdio: "ignore" }
  );
  child.unref();
}
