// Native Windows Win32 FFI via koffi (user32.dll, kernel32.dll, dwmapi.dll).
// Replaces slow PowerShell subprocess spawns (~900ms) with direct native calls (<5ms)
// for window enumeration, foreground inspection, window focusing, DPI-aware display
// metrics, and window state/geometry.

const koffi = require('koffi');
const path = require('path');

const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');
let dwmapi = null;
try {
  dwmapi = koffi.load('dwmapi.dll');
} catch {
  dwmapi = null;
}

// Guard struct declarations against Next.js multi-bundle re-evaluation.
function safeStruct(name, fields) {
  try {
    koffi.struct(name, fields);
  } catch (e) {
    if (!/Duplicate type name/.test(String(e))) throw e;
  }
}

safeStruct('WIN32_RECT', {
  left: 'long',
  top: 'long',
  right: 'long',
  bottom: 'long',
});

safeStruct('MONITORINFO', {
  cbSize: 'uint32',
  rcMonitor: 'WIN32_RECT',
  rcWork: 'WIN32_RECT',
  dwFlags: 'uint32',
});

// ─── User32 / Kernel32 / Dwmapi bindings ───────────────────────────────────
const GetForegroundWindow = user32.func('intptr GetForegroundWindow()');
const GetWindowTextW = user32.func('int GetWindowTextW(intptr hWnd, void *lpString, int nMaxCount)');
const GetWindowTextLengthW = user32.func('int GetWindowTextLengthW(intptr hWnd)');
const GetWindowThreadProcessId = user32.func('uint32 GetWindowThreadProcessId(intptr hWnd, _Out_ uint32 *lpdwProcessId)');
const IsWindowVisible = user32.func('bool IsWindowVisible(intptr hWnd)');
const IsIconic = user32.func('bool IsIconic(intptr hWnd)');
const IsZoomed = user32.func('bool IsZoomed(intptr hWnd)');
const ShowWindowAsync = user32.func('bool ShowWindowAsync(intptr hWnd, int nCmdShow)');
const BringWindowToTop = user32.func('bool BringWindowToTop(intptr hWnd)');
const SetForegroundWindow = user32.func('bool SetForegroundWindow(intptr hWnd)');
const GetCurrentThreadId = kernel32.func('uint32 GetCurrentThreadId()');
const AttachThreadInput = user32.func('bool AttachThreadInput(uint32 idAttach, uint32 idAttachTo, bool fAttach)');
const GetWindowRect = user32.func('bool GetWindowRect(intptr hWnd, _Out_ WIN32_RECT *lpRect)');
const SetWindowPos = user32.func('bool SetWindowPos(intptr hWnd, intptr hWndInsertAfter, int X, int Y, int cx, int cy, uint32 uFlags)');
const SwitchToThisWindow = (() => {
  try { return user32.func('void SwitchToThisWindow(intptr hWnd, bool fUnknown)'); } catch { return null; }
})();
const SetFocus = (() => {
  try { return user32.func('intptr SetFocus(intptr hWnd)'); } catch { return null; }
})();
const keybd_event = (() => {
  try { return user32.func('void keybd_event(uint8 bVk, uint8 bScan, uint32 dwFlags, intptr dwExtraInfo)'); } catch { return null; }
})();
const GetWindowLongW = user32.func('int32 GetWindowLongW(intptr hWnd, int nIndex)');
const EnumChildWindows = user32.func('bool EnumChildWindows(intptr parent, void *cb, intptr data)');
const EnumWindows = user32.func('bool EnumWindows(void *lpEnumFunc, intptr lParam)');
const EnumDisplayMonitors = user32.func('bool EnumDisplayMonitors(intptr hdc, void *lprcClip, void *lpfnEnum, intptr dwData)');
const GetMonitorInfoW = user32.func('bool GetMonitorInfoW(intptr hMonitor, void *lpmi)');
const GetDpiForWindow = (() => {
  try {
    return user32.func('uint32 GetDpiForWindow(intptr hwnd)');
  } catch {
    return null;
  }
})();

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const OpenProcess = kernel32.func('intptr OpenProcess(uint32 dwDesiredAccess, bool bInheritHandle, uint32 dwProcessId)');
const CloseHandle = kernel32.func('bool CloseHandle(intptr hObject)');
const QueryFullProcessImageNameW = kernel32.func('bool QueryFullProcessImageNameW(intptr hProcess, uint32 dwFlags, void *lpExeName, _Inout_ uint32 *lpdwSize)');

const DwmGetWindowAttribute = dwmapi
  ? dwmapi.func('int32 DwmGetWindowAttribute(intptr hwnd, uint32 dwAttribute, void *pvAttribute, uint32 cbAttribute)')
  : null;

const EnumWindowsProto = (() => {
  try {
    return koffi.proto('bool SynapseEnumWindowsCb(intptr hwnd, intptr lParam)');
  } catch {
    return 'SynapseEnumWindowsCb';
  }
})();

const EnumMonitorsProto = (() => {
  try {
    return koffi.proto('bool SynapseEnumMonitorsCb(intptr hMonitor, intptr hdcMonitor, void *lprcMonitor, intptr dwData)');
  } catch {
    return 'SynapseEnumMonitorsCb';
  }
})();

const GWLP_EXSTYLE = -20;
const WS_EX_TOOLWINDOW = 0x00000080;
const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
const DWMWA_CLOAKED = 14;

function readWindowTitle(hwnd) {
  if (!hwnd) return '';
  const len = GetWindowTextLengthW(hwnd);
  if (len <= 0) return '';
  const buf = Buffer.alloc((len + 2) * 2);
  const copied = GetWindowTextW(hwnd, buf, len + 1);
  if (copied <= 0) return '';
  return buf.toString('utf16le', 0, copied * 2);
}

function getProcessExeAndName(pid) {
  if (!pid) return { process: '', exe: '' };
  const hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
  if (!hProc) return { process: '', exe: '' };
  try {
    const buf = Buffer.alloc(1024);
    const sizeBuf = Buffer.alloc(4);
    sizeBuf.writeUInt32LE(512, 0);
    const ok = QueryFullProcessImageNameW(hProc, 0, buf, sizeBuf);
    if (!ok) return { process: '', exe: '' };
    const chars = sizeBuf.readUInt32LE(0);
    const exe = buf.toString('utf16le', 0, chars * 2);
    const base = path.basename(exe, path.extname(exe));
    return { process: base, exe };
  } finally {
    CloseHandle(hProc);
  }
}

function isCloaked(hwnd) {
  if (!DwmGetWindowAttribute) return false;
  const buf = Buffer.alloc(4);
  const hr = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, buf, 4);
  return hr === 0 && buf.readUInt32LE(0) !== 0;
}

/** Fast native enumeration of all visible top-level titled windows + foreground info. */
function getDesktopContextNative(limit = 30) {
  const fgHwnd = Number(GetForegroundWindow() || 0);
  const fgTitle = readWindowTitle(fgHwnd);
  const pidBuf = Buffer.alloc(4);
  let fgProcess = '';
  if (fgHwnd) {
    GetWindowThreadProcessId(fgHwnd, pidBuf);
    const fgPid = pidBuf.readUInt32LE(0);
    fgProcess = getProcessExeAndName(fgPid).process;
  }

  const windows = [];
  const exeCache = new Map();

  const cb = koffi.register((hwnd) => {
    if (windows.length >= limit) return false;
    if (!IsWindowVisible(hwnd)) return true;
    const ex = GetWindowLongW(hwnd, GWLP_EXSTYLE);
    if ((ex & WS_EX_TOOLWINDOW) !== 0) return true;
    if (isCloaked(hwnd)) return true;

    const title = readWindowTitle(hwnd);
    if (!title || !title.trim()) return true;

    GetWindowThreadProcessId(hwnd, pidBuf);
    const pid = pidBuf.readUInt32LE(0);
    let info = exeCache.get(pid);
    if (!info) {
      info = getProcessExeAndName(pid);
      exeCache.set(pid, info);
    }
    windows.push({
      process: info.process,
      title,
      hwnd: Number(hwnd),
      pid,
    });
    return true;
  }, koffi.pointer(EnumWindowsProto));

  try {
    EnumWindows(cb, 0);
  } finally {
    koffi.unregister(cb);
  }

  return {
    foregroundTitle: fgTitle,
    foregroundProcess: fgProcess,
    foregroundHwnd: fgHwnd || undefined,
    windows,
  };
}

/** Fast native window focus without spawning PowerShell. */
function focusWindowNative(match) {
  const q = String(match || '').trim().toLowerCase();
  if (!q) return null;
  const ctx = getDesktopContextNative(50);
  const target = ctx.windows.find(
    (w) => w.title.toLowerCase().includes(q) || w.process.toLowerCase().includes(q)
  );
  if (!target || !target.hwnd) return null;

  return focusExact(target.hwnd);
}

function focusExact(h) {
  const target = getDesktopContextNative(80).windows.find(w=>w.hwnd===h);
  if (!target) return null;
  const isFg = () => Number(GetForegroundWindow() || 0) === h;
  if (isFg()) return { process: target.process, title: target.title, hwnd: h };
  const wasIconic = IsIconic(h);
  if (wasIconic) ShowWindowAsync(h, 9); // SW_RESTORE

  // Attach the foreground, target and caller input queues so Windows permits
  // SetForegroundWindow even when this Node process is not foreground.
  const attachFocus = () => {
    const fg = Number(GetForegroundWindow() || 0);
    const tmp = Buffer.alloc(4);
    const fgThread = fg ? GetWindowThreadProcessId(fg, tmp) : 0;
    const tgThread = GetWindowThreadProcessId(h, tmp);
    const caller = GetCurrentThreadId();
    const attached = [];
    const attach = (a, b) => {
      if (a && b && a !== b && AttachThreadInput(a, b, true)) attached.push([a, b]);
    };
    attach(fgThread, tgThread);
    attach(fgThread, caller);
    attach(tgThread, caller);
    try {
      BringWindowToTop(h);
      ShowWindowAsync(h, 5); // SW_SHOW without un-maximizing
      SetForegroundWindow(h);
      if (SetFocus) { try { SetFocus(h); } catch {} }
    } finally {
      for (const [a, b] of attached) AttachThreadInput(a, b, false);
    }
  };

  attachFocus();
  if (!isFg()) {
    // A synthetic Alt tap makes this process the last-input owner when the
    // foreground lock rejects a plain SetForegroundWindow call.
    if (keybd_event) {
      try {
        keybd_event(0x12, 0, 0, 0);
        keybd_event(0x12, 0, 2, 0);
      } catch {}
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      attachFocus();
    }
  }
  if (!isFg() && SwitchToThisWindow) {
    try { SwitchToThisWindow(h, true); } catch {}
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 70);
  }
  if (!isFg() && !wasIconic) {
    // Last resort for immersive/UWP windows: a minimize/restore cycle resets
    // the foreground owner without closing the app or losing its state.
    ShowWindowAsync(h, 6); // SW_MINIMIZE
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 130);
    ShowWindowAsync(h, 9); // SW_RESTORE
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 130);
    attachFocus();
  }

  return { process: target.process, title: target.title, hwnd: h };
}

/** Native window bounds, DPI, minimized/maximized state. */
function getWindowStateNative(hwnd) {
  if (!hwnd) return null;
  const rectBuf = koffi.alloc('WIN32_RECT', 1);
  let rect = null;
  if (DwmGetWindowAttribute) {
    const dwmBuf = Buffer.alloc(16);
    if (DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, dwmBuf, 16) === 0) {
      const left = dwmBuf.readInt32LE(0);
      const top = dwmBuf.readInt32LE(4);
      const right = dwmBuf.readInt32LE(8);
      const bottom = dwmBuf.readInt32LE(12);
      rect = { x: left, y: top, w: right - left, h: bottom - top };
    }
  }
  if (!rect && GetWindowRect(hwnd, rectBuf)) {
    const r = koffi.decode(rectBuf, 'WIN32_RECT');
    rect = { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top };
  }
  return {
    hwnd,
    title: readWindowTitle(hwnd),
    visible: Boolean(IsWindowVisible(hwnd)),
    minimized: Boolean(IsIconic(hwnd)),
    maximized: Boolean(IsZoomed(hwnd)),
    dpi: GetDpiForWindow ? Number(GetDpiForWindow(hwnd) || 96) : 96,
    rect,
  };
}

function setWindowBoundsNative(hwnd, x, y, w, h) {
  if (!hwnd) return false;
  return Boolean(SetWindowPos(hwnd, 0, Math.round(x), Math.round(y), Math.round(w), Math.round(h), 0x0004 /* SWP_NOZORDER */));
}

function getDisplaysNative() {
  const displays = [];
  const miSize = koffi.sizeof('MONITORINFO');
  const cb = koffi.register((hMonitor) => {
    const buf = Buffer.alloc(miSize);
    buf.writeUInt32LE(miSize, 0);
    if (GetMonitorInfoW(hMonitor, buf)) {
      const mi = koffi.decode(buf, 'MONITORINFO');
      displays.push({
        primary: (mi.dwFlags & 1) !== 0,
        bounds: {
          x: mi.rcMonitor.left,
          y: mi.rcMonitor.top,
          w: mi.rcMonitor.right - mi.rcMonitor.left,
          h: mi.rcMonitor.bottom - mi.rcMonitor.top,
        },
        workArea: {
          x: mi.rcWork.left,
          y: mi.rcWork.top,
          w: mi.rcWork.right - mi.rcWork.left,
          h: mi.rcWork.bottom - mi.rcWork.top,
        },
      });
    }
    return true;
  }, koffi.pointer(EnumMonitorsProto));

  try {
    EnumDisplayMonitors(0, null, cb, 0);
  } finally {
    koffi.unregister(cb);
  }
  return displays;
}

function primaryPixels(){
  const getDC=user32.func('intptr_t __stdcall GetDC(intptr_t)');
  const release=user32.func('int __stdcall ReleaseDC(intptr_t, intptr_t)');
  const caps=koffi.load('gdi32.dll').func('int __stdcall GetDeviceCaps(intptr_t, int)');
  const dc=getDC(0);
  if(!dc)throw Error("Display unavailable");
  try{return {width:caps(dc,118),height:caps(dc,117)}}finally{release(0,dc)}
}
// UWP may show a system-owned ApplicationFrameHost around a packaged child.
function windowExecutables(hwnd) {
  const ids = new Set()
  const inspect = handle => {
    const pid = Buffer.alloc(4)
    GetWindowThreadProcessId(handle, pid)
    ids.add(pid.readUInt32LE(0))
    return ids.size < 32
  }
  inspect(hwnd)
  const owner = getProcessExeAndName([...ids][0])
  if (owner.process.toLowerCase() === 'applicationframehost') {
    const cb = koffi.register(inspect, koffi.pointer(EnumWindowsProto))
    try { EnumChildWindows(hwnd, cb, 0) } finally { koffi.unregister(cb) }
  }
  return [...ids].map(pid => getProcessExeAndName(pid).exe).filter(Boolean)
}

module.exports = {
  windowExecutables,
  primaryPixels,
  getDesktopContextNative,
  focusWindowNative, focusExact,
  getWindowStateNative,
  setWindowBoundsNative,
  getDisplaysNative,
};
