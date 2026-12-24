// Action tape undo executors.
//
// Each executor reverses one recorded file (or clipboard) change using only
// the payload captured when the action ran. No shell, no guessed paths.
// Missing sources and name collisions are failures, never overwrites.

import crypto from "crypto";
import { execFile } from "child_process";
import fs from "fs/promises";
import path from "path";
import type { TapeEntry } from "./tape";

export interface ExecutorResult {
  ok: boolean;
  /** Items reversed. */
  done: number;
  /** Items that could not be reversed. */
  failed: number;
  errors: string[];
  /** One short line for the orb reply. */
  summary: string;
}

function emptyResult(summary: string, errors: string[] = []): ExecutorResult {
  const failed = errors.length > 0 ? 1 : 0;
  return { ok: false, done: 0, failed, errors, summary };
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function fileSha256(p: string): Promise<string> {
  const buf = await fs.readFile(p);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

type MovePair = { from: string; to: string };

function readMoves(payload: Record<string, unknown>): MovePair[] {
  const raw = payload.moves;
  if (Array.isArray(raw)) {
    return raw
      .map((m) => m as Partial<MovePair>)
      .filter((m) => typeof m?.from === "string" && typeof m?.to === "string")
      .map((m) => ({ from: m.from as string, to: m.to as string }));
  }
  if (typeof payload.from === "string" && typeof payload.to === "string") {
    return [{ from: payload.from, to: payload.to }];
  }
  return [];
}

/** Move files back to their original paths, newest move first. */
async function fsMoveBack(payload: Record<string, unknown>): Promise<ExecutorResult> {
  const moves = readMoves(payload);
  if (!moves.length) return emptyResult("No file moves were stored for this action.");
  const errors: string[] = [];
  let done = 0;
  for (const m of [...moves].reverse()) {
    const name = path.basename(m.to);
    try {
      if (!(await exists(m.to))) {
        errors.push(`Can't find ${name} where the action put it.`);
        continue;
      }
      if (await exists(m.from)) {
        errors.push(`A file named ${path.basename(m.from)} exists again. Left both in place.`);
        continue;
      }
      await fs.mkdir(path.dirname(m.from), { recursive: true });
      await fs.rename(m.to, m.from);
      done++;
    } catch (e) {
      errors.push(`Could not move ${name} back: ${(e as Error).message.slice(0, 120)}`);
    }
  }
  const failed = moves.length - done;
  const summary =
    failed === 0
      ? `Put ${done} file${done === 1 ? "" : "s"} back.`
      : `Put ${done} of ${moves.length} files back.`;
  return { ok: failed === 0 && done > 0, done, failed, errors, summary };
}

/** Remove a file or folder that the action created. Never removes filled folders. */
async function fsRemoveCreated(payload: Record<string, unknown>): Promise<ExecutorResult> {
  const target = typeof payload.path === "string" ? payload.path : "";
  if (!target) return emptyResult("No path was stored for this action.");
  const name = path.basename(target);
  try {
    const st = await fs.lstat(target);
    if (st.isDirectory()) {
      // Only remove the folder if it is still empty.
      await fs.rmdir(target);
      return { ok: true, done: 1, failed: 0, errors: [], summary: `Removed the folder ${name}.` };
    }
    if (typeof payload.sha256 === "string" && payload.sha256) {
      const now = await fileSha256(target);
      if (now !== payload.sha256) {
        return emptyResult(`The file ${name} changed after it was written, so it was left in place.`, [
          "file changed",
        ]);
      }
    }
    await fs.unlink(target);
    return { ok: true, done: 1, failed: 0, errors: [], summary: `Removed ${name}.` };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return emptyResult(`${name} is already gone.`, ["already gone"]);
    }
    if (code === "ENOTEMPTY") {
      return emptyResult(`The folder ${name} is not empty, so it was left in place.`, [
        "folder not empty",
      ]);
    }
    return emptyResult(`Could not remove ${name}: ${(e as Error).message.slice(0, 120)}`, [
      (e as Error).message,
    ]);
  }
}

/** Restore an edited file from its exact backup copy and remove the backup. */
async function fsRestoreContent(payload: Record<string, unknown>): Promise<ExecutorResult> {
  const target = typeof payload.path === "string" ? payload.path : "";
  const backupPath = typeof payload.backupPath === "string" ? payload.backupPath : "";
  if (!target || !backupPath) return emptyResult("No verified backup was stored for this edit.");
  try {
    const current = await fs.readFile(target, "utf8").catch(() => null);
    if (current === null) return emptyResult("The edited file is missing; left the backup in place.");
    if (typeof payload.sha256 === "string" && crypto.createHash("sha256").update(current).digest("hex") !== payload.sha256) {
      return emptyResult("The edited file changed after JARVIS wrote it. Left it in place.");
    }
    const previous = await fs.readFile(backupPath, "utf8");
    await fs.writeFile(target, previous, "utf8");
    if (await fs.readFile(target, "utf8") !== previous) return emptyResult("Could not verify the restored contents.");
    await fs.unlink(backupPath).catch(() => {});
    return { ok: true, done: 1, failed: 0, errors: [], summary: `Restored ${path.basename(target)}.` };
  } catch (e) {
    return emptyResult(`Could not restore ${path.basename(target)}: ${(e as Error).message.slice(0, 120)}`, [(e as Error).message]);
  }
}

/** Restore a deleted item from its tape backup. Never overwrites an existing path. */
async function fsRestoreBackup(payload: Record<string, unknown>): Promise<ExecutorResult> {
  const backupPath = typeof payload.backupPath === "string" ? payload.backupPath : "";
  const originalPath = typeof payload.originalPath === "string" ? payload.originalPath : "";
  if (!backupPath || !originalPath) {
    return emptyResult("No backup was stored for this action.");
  }
  const name = path.basename(originalPath);
  if (!(await exists(backupPath))) {
    return emptyResult(`The backup for ${name} is missing.`, ["backup missing"]);
  }
  if (await exists(originalPath)) {
    return emptyResult(
      `A file named ${name} exists again. Left it in place; the backup is kept.`,
      ["target exists"]
    );
  }
  try {
    await fs.mkdir(path.dirname(originalPath), { recursive: true });
    const st = await fs.lstat(backupPath);
    if (payload.stamp&&(!st.isFile()||st.isSymbolicLink()))return emptyResult("The recovery copy changed.",["Invalid recovery file"])
    if (st.isDirectory()) {
      await fs.cp(backupPath, originalPath, { recursive: true });
      await fs.rm(backupPath, { recursive: true, force: true });
    } else {
      if(payload.stamp){
        const s=await fs.lstat(backupPath,{bigint:true})
        if(!s.isFile()||s.nlink!==1n||[s.dev,s.ino,s.birthtimeNs,s.mtimeNs,s.size].join("-")!==payload.stamp||
           (await fs.realpath(path.dirname(originalPath))).toLowerCase()!==path.dirname(originalPath).toLowerCase())
          return emptyResult("Recovery file or destination changed.",["Check the recovery copy."])
        await fs.link(backupPath,originalPath)
      }else await fs.copyFile(backupPath, originalPath,fs.constants.COPYFILE_EXCL);
      await fs.unlink(backupPath);
    }
    return { ok: true, done: 1, failed: 0, errors: [], summary: `Restored ${name}.` };
  } catch (e) {
    return emptyResult(`Could not restore ${name}: ${(e as Error).message.slice(0, 120)}`, [
      (e as Error).message,
    ]);
  }
}

/** Put the previous clipboard text back (Windows only). */
async function clipboardRestore(payload: Record<string, unknown>): Promise<ExecutorResult> {
  if (typeof payload.previous !== "string") {
    return emptyResult("There was no earlier clipboard text to restore.", ["no previous text"]);
  }
  if (process.platform !== "win32") {
    return emptyResult("Clipboard undo is only available on Windows.", ["not windows"]);
  }
  try {
    const { getWinHelper } = await import("@/lib/synapse/winHelper");
    const res = await getWinHelper().request<{ ok?: boolean }>(
      "clipboard_set",
      { text: payload.previous },
      5000
    );
    if (res?.ok) {
      return { ok: true, done: 1, failed: 0, errors: [], summary: "Put the old clipboard text back." };
    }
  } catch {
    // fall through
  }
  return emptyResult("Could not put the old clipboard text back.", ["clipboard set failed"]);
}

function runPowerShell(script: string, timeoutMs = 8000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 64 * 1024 },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(String(stdout || ""));
      }
    );
  });
}

const APP_TITLES: Record<string, string> = {
  code: "VS Code",
  edge: "Microsoft Edge",
  chrome: "Google Chrome",
  explorer: "File Explorer",
  settings: "Settings",
  "task manager": "Task Manager",
  terminal: "Windows Terminal",
};

function appTitle(app: string): string {
  return APP_TITLES[app] ?? app.replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Ask the window we opened to close. A save prompt keeps it open and fails cleanly. */
async function appClose(payload: Record<string, unknown>): Promise<ExecutorResult> {
  const app = typeof payload.app === "string" ? payload.app : "";
  if (!app) return emptyResult("No app was stored for this action.");
  const name = appTitle(app);
  if (process.platform !== "win32") {
    return emptyResult("Closing an app is only available on Windows.", ["not windows"]);
  }
  const hwnd = typeof payload.hwnd === "number" ? payload.hwnd : Number(payload.hwnd);
  if (!Number.isFinite(hwnd) || hwnd <= 0) {
    return emptyResult(`The window for ${name} was not stored, so I can't close it safely.`, [
      "no window",
    ]);
  }
  const script = `Add-Type @"
using System;
using System.Runtime.InteropServices;
public class JarvisWinClose {
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
}
"@
$h=[IntPtr]::new([long]${hwnd})
if(-not [JarvisWinClose]::IsWindow($h) -or -not [JarvisWinClose]::IsWindowVisible($h)){ 'GONE'; exit }
[JarvisWinClose]::PostMessage($h,0x0010,[IntPtr]::Zero,[IntPtr]::Zero) | Out-Null
for($i=0;$i -lt 25;$i++){ Start-Sleep -Milliseconds 120; if(-not [JarvisWinClose]::IsWindow($h) -or -not [JarvisWinClose]::IsWindowVisible($h)){ 'GONE'; exit } }
'STILL'`;
  try {
    const out = await runPowerShell(script);
    const status = out.trim().split(/\r?\n/).pop() || "";
    if (status === "GONE") {
      return { ok: true, done: 1, failed: 0, errors: [], summary: `Closed ${name}.` };
    }
    if (status === "STILL") {
      return emptyResult(`${name} is still open. Close it yourself, then try undo again.`, [
        "still open",
      ]);
    }
    return emptyResult(`Could not confirm that ${name} closed.`, [status.slice(0, 120)]);
  } catch (e) {
    return emptyResult(`Could not close ${name}: ${(e as Error).message.slice(0, 120)}`, [
      (e as Error).message,
    ]);
  }
}

/** Run the undo executor recorded on one tape entry. */
export async function runExecutor(entry: TapeEntry): Promise<ExecutorResult> {
  if (!entry.undo) {
    return emptyResult(`Can't undo that: ${entry.label} cannot be reversed.`, ["irreversible"]);
  }
  const { executor, payload } = entry.undo;
  try {
    switch (executor) {
      case "fs_move_back":
        return await fsMoveBack(payload);
      case "fs_remove_created":
        return await fsRemoveCreated(payload);
      case "fs_restore_content":
        return await fsRestoreContent(payload);
      case "fs_restore_backup":
        return await fsRestoreBackup(payload);
      case "clipboard_restore":
        return await clipboardRestore(payload);
      case "app_close":
        return await appClose(payload);
      case "noop":
        return { ok: true, done: 0, failed: 0, errors: [], summary: "Nothing to reverse." };
      default:
        return emptyResult(`Unknown undo method for ${entry.label}.`);
    }
  } catch (e) {
    return emptyResult(`Could not undo ${entry.label}: ${(e as Error).message.slice(0, 120)}`, [
      (e as Error).message,
    ]);
  }
}
