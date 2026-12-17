param(
  [Parameter(Mandatory = $true)][string]$File,
  [Parameter(Mandatory = $true)][string]$TitleMatch,
  [long]$TargetHwnd = 0,
  [int]$Chunk = 1200,
  [int]$GapMs = 85
)

# Guarded, in-process chunked paste rail.
#
# Why in-process (one STA PowerShell host instead of spawning per chunk):
#   Spawning a new PowerShell process for GetForegroundWindow + Set-Clipboard on
#   every 900-char chunk took ~1s per chunk (40-90s for long files), giving
#   notifications, auto-saves and window re-renders a huge window to steal
#   focus. Running the loop in one STA host checks the foreground HWND + title
#   in <1ms, sets the clipboard with retry, and streams chunks in ~1-4s total.

Add-Type -AssemblyName System.Windows.Forms, UIAutomationClient, UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public class JPasteGuard {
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
if ([string]::IsNullOrEmpty($text)) {
  @{ ok = $true; pasted = 0; total = 0 } | ConvertTo-Json -Compress
  exit 0
}

$needle = $TitleMatch.ToLowerInvariant()
$targetPtr = [IntPtr]::new($TargetHwnd)

function Test-TargetInFront {
  $fg = [JPasteGuard]::GetForegroundWindow()
  $title = [JPasteGuard]::GetTitle($fg)
  $titleOk = $title.ToLowerInvariant().Contains($needle)
  if ($TargetHwnd -gt 0) {
    return @{
      ok = ($fg -eq $targetPtr -and $titleOk)
      fg = $fg
      title = $title
    }
  }
  return @{
    ok = $titleOk
    fg = $fg
    title = $title
  }
}

function Test-ModalStealingFocus {
  try {
    $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $focused) { return $false }
    $ct = $focused.Current.ControlType.ProgrammaticName
    if ($ct -eq "ControlType.Button" -or $ct -eq "ControlType.MenuItem" -or $ct -eq "ControlType.Menu") {
      return $true
    }
  } catch {
    # UIA transient error — don't abort on a query hiccup
  }
  return $false
}

$stopFlag = Join-Path $env:TEMP "jarvis-synapse-stop.flag"
$pasted = 0
for ($i = 0; $i -lt $text.Length; $i += $Chunk) {
  if (Test-Path -LiteralPath $stopFlag) {
    @{
      ok = $false
      pasted = $pasted
      total = $text.Length
      lostTo = ""
      reason = "emergency stop triggered at char $pasted of $($text.Length)"
    } | ConvertTo-Json -Compress
    exit 0
  }
  $inFront = Test-TargetInFront
  if (-not $inFront.ok) {
    $lostTo = $inFront.title
    $restored = $false
    for ($retry = 0; $retry -lt 3; $retry++) {
      if ($TargetHwnd -gt 0) {
        [JPasteGuard]::ForceFocus($targetPtr)
      }
      Start-Sleep -Milliseconds 320
      $check = Test-TargetInFront
      if ($check.ok) {
        $restored = $true
        break
      }
      $lostTo = $check.title
    }
    if (-not $restored) {
      @{
        ok = $false
        pasted = $pasted
        total = $text.Length
        lostTo = $lostTo
        reason = "focus moved to `"$lostTo`" at char $pasted of $($text.Length)"
      } | ConvertTo-Json -Compress
      exit 0
    }
  }

  # If an in-window modal/notification button took focus, pause briefly so it can settle.
  if (Test-ModalStealingFocus) {
    Start-Sleep -Milliseconds 350
    if (Test-ModalStealingFocus) {
      @{
        ok = $false
        pasted = $pasted
        total = $text.Length
        lostTo = (Test-TargetInFront).title
        reason = "an editor modal or notification held focus at char $pasted of $($text.Length)"
      } | ConvertTo-Json -Compress
      exit 0
    }
  }

  $len = [Math]::Min($Chunk, $text.Length - $i)
  $piece = $text.Substring($i, $len)

  try {
    [System.Windows.Forms.Clipboard]::SetDataObject($piece, $true, 6, 25)
  } catch {
    @{
      ok = $false
      pasted = $pasted
      total = $text.Length
      lostTo = (Test-TargetInFront).title
      reason = "clipboard was locked at char $pasted of $($text.Length)"
    } | ConvertTo-Json -Compress
    exit 0
  }

  Start-Sleep -Milliseconds 15
  [System.Windows.Forms.SendKeys]::SendWait("^v")
  $pasted += $len
  Start-Sleep -Milliseconds $GapMs
}

@{ ok = $true; pasted = $pasted; total = $text.Length } | ConvertTo-Json -Compress
