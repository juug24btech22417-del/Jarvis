param(
  [Parameter(Mandatory = $true)][string]$File,
  [Parameter(Mandatory = $true)][string]$TitleMatch,
  [long]$TargetHwnd = 0,
  [int]$SettleMs = 120
)

# Atomic document paste.
#
# The chunked rail pasted 900-1200 chars at a time, which meant a long file
# needed dozens of "is the editor still in front?" checks spread over tens of
# seconds. One notification was enough to abort half-written code. This script
# instead verifies the target once, selects the whole document, and pastes the
# entire file in a single Ctrl+V, so the only instant that can go wrong is the
# few hundred milliseconds around the paste. Selecting all first also makes a
# retry REPLACE the document instead of duplicating it.

Add-Type -AssemblyName System.Windows.Forms, UIAutomationClient, UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public class JDocPaste {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", SetLastError=true)] public static extern int GetWindowText(IntPtr h, StringBuilder t, int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);

  public static string GetTitle(IntPtr h) {
    if (h == IntPtr.Zero) return "";
    var sb = new StringBuilder(512);
    GetWindowText(h, sb, 512);
    return sb.ToString();
  }

  public static void ForceFocus(IntPtr h) {
    if (h == IntPtr.Zero) return;
    if (IsIconic(h)) {
      ShowWindowAsync(h, 9);
      System.Threading.Thread.Sleep(150);
    }
    BringWindowToTop(h);
    SetForegroundWindow(h);
    IntPtr fg = GetForegroundWindow();
    if (fg != h && fg != IntPtr.Zero) {
      uint t1 = 0, t2 = 0;
      uint fgThread = GetWindowThreadProcessId(fg, out t1);
      uint tgThread = GetWindowThreadProcessId(h, out t2);
      if (fgThread != 0 && tgThread != 0 && fgThread != tgThread) {
        AttachThreadInput(fgThread, tgThread, true);
        SetForegroundWindow(h);
        BringWindowToTop(h);
        AttachThreadInput(fgThread, tgThread, false);
      }
    }
  }
}
"@

$text = [System.IO.File]::ReadAllText($File, [System.Text.Encoding]::UTF8)
$needle = $TitleMatch.ToLowerInvariant()
$targetPtr = [IntPtr]::new($TargetHwnd)

function Get-InFront {
  $fg = [JDocPaste]::GetForegroundWindow()
  $title = [JDocPaste]::GetTitle($fg)
  $ok = $title.ToLowerInvariant().Contains($needle)
  if ($TargetHwnd -gt 0) { $ok = $ok -and ($fg -eq $targetPtr) }
  return [pscustomobject]@{ Ok = $ok; Handle = $fg; Title = $title }
}

function Focus-Target {
  for ($i = 0; $i -lt 4; $i++) {
    $s = Get-InFront
    if ($s.Ok) { return $true }
    if ($TargetHwnd -gt 0) { [JDocPaste]::ForceFocus($targetPtr) }
    Start-Sleep -Milliseconds 260
  }
  return (Get-InFront).Ok
}

# Which control holds the caret, and does it belong to the window we targeted?
# This is stricter than the window title: VS Code can have its quick-open box or
# a notification focused while the title still names our file.
function Get-FocusedInfo {
  try {
    $el = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $el) { return [pscustomobject]@{ Type = ""; Name = ""; Hwnd = 0 } }
    $ct = $el.Current.ControlType.ProgrammaticName
    $name = $el.Current.Name
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $node = $el
    $hwnd = 0
    for ($i = 0; $i -lt 24 -and $node; $i++) {
      try {
        $h = $node.Current.NativeWindowHandle
        if ($h -and $h -ne 0) { $hwnd = [int64]$h; break }
      } catch { }
      try { $node = $walker.GetParent($node) } catch { $node = $null }
    }
    return [pscustomobject]@{ Type = $ct; Name = $name; Hwnd = $hwnd }
  } catch {
    return [pscustomobject]@{ Type = ""; Name = ""; Hwnd = 0 }
  }
}

function Fail($reason, $pasted) {
  $s = Get-InFront
  @{
    ok = $false
    pasted = $pasted
    total = $text.Length
    title = $s.Title
    reason = $reason
  } | ConvertTo-Json -Compress
  exit 0
}

if (-not (Focus-Target)) {
  $s = Get-InFront
  Fail "focus moved to `"$($s.Title)`" at char 0 of $($text.Length)" 0
}

# A modal or notification button holding focus would swallow the paste. Escape
# is the universal dismissal; refocus afterwards and continue.
$info = Get-FocusedInfo
if ($info.Type -match 'Button|MenuItem|Menu$') {
  Start-Sleep -Milliseconds 250
  $info = Get-FocusedInfo
  if ($info.Type -match 'Button|MenuItem|Menu$') {
    [System.Windows.Forms.SendKeys]::SendWait("{ESC}")
    Start-Sleep -Milliseconds 250
    Focus-Target | Out-Null
    $info = Get-FocusedInfo
  }
}

if (-not (Get-InFront).Ok) {
  $s = Get-InFront
  Fail "focus moved to `"$($s.Title)`" before the paste of $($text.Length) chars" 0
}

# Replace, never append: a retry after a half-finished attempt must not double
# the file. ^a is the same keystroke every editor and text box understands.
[System.Windows.Forms.SendKeys]::SendWait("^a")
Start-Sleep -Milliseconds $SettleMs

try {
  [System.Windows.Forms.Clipboard]::SetDataObject($text, $true, 8, 40)
} catch {
  Fail "clipboard was locked before the paste of $($text.Length) chars" 0
}

# The only instant that matters: check immediately before Ctrl+V.
$final = Get-InFront
if (-not $final.Ok) {
  Fail "focus moved to `"$($final.Title)`" immediately before the paste of $($text.Length) chars" 0
}

[System.Windows.Forms.SendKeys]::SendWait("^v")
Start-Sleep -Milliseconds 420

$after = Get-InFront
@{
  ok = $true
  pasted = $text.Length
  total = $text.Length
  title = $after.Title
  focused = $info.Type
} | ConvertTo-Json -Compress
