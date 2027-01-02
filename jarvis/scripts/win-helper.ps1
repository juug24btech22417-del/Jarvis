# Persistent warm Windows helper for UI Automation, Screen Capture, OCR, and Clipboard.
# Communicates via newline-delimited JSON on stdin/stdout so JARVIS pays the
# .NET / WinRT / UIA initialization cost ONCE instead of spawning PowerShell per call.

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing, System.Runtime.WindowsRuntime
Add-Type @"
using System;
using System.Runtime.InteropServices;

public class JSynapseWin {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] public static extern bool SetFocus(IntPtr h);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr h, bool altTab);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  // Type text as real Unicode keystrokes. No clipboard is touched, so other
  // clipboard watchers (like the Orb's copy dock) never see a fake copy.
  public static int TypeUnicode(string text) {
    if (String.IsNullOrEmpty(text)) return 0;
    int total = 0;
    int cap = 64;
    INPUT[] batch = new INPUT[cap];
    int n = 0;
    for (int i = 0; i < text.Length; i++) {
      ushort scan = (ushort)text[i];
      if (scan == 10) scan = 13;
      if (scan == 0) continue;
      INPUT down = new INPUT();
      down.type = 1;
      down.u.ki.wVk = 0;
      down.u.ki.wScan = scan;
      down.u.ki.dwFlags = 0x0004;
      down.u.ki.time = 0;
      down.u.ki.dwExtraInfo = UIntPtr.Zero;
      INPUT up = down;
      up.u.ki.dwFlags = 0x0004 | 0x0002;
      batch[n++] = down;
      batch[n++] = up;
      if (n >= cap) {
        uint sent = SendInput((uint)n, batch, Marshal.SizeOf(typeof(INPUT)));
        if (sent == 0) return total;
        total += (int)sent / 2;
        n = 0;
      }
    }
    if (n > 0) {
      uint sent = SendInput((uint)n, batch, Marshal.SizeOf(typeof(INPUT)));
      total += (int)sent / 2;
    }
    return total;
  }
  // Send Backspace keys (for correcting streamed speech partials).
  public static int Backspace(int count) {
    if (count <= 0) return 0;
    if (count > 400) count = 400;
    INPUT[] batch = new INPUT[count * 2];
    for (int i = 0; i < count; i++) {
      INPUT down = new INPUT();
      down.type = 1;
      down.u.ki.wVk = 0x08;
      down.u.ki.wScan = 0;
      down.u.ki.dwFlags = 0;
      batch[i * 2] = down;
      INPUT up = down;
      up.u.ki.dwFlags = 0x0002;
      batch[i * 2 + 1] = up;
    }
    uint sent = SendInput((uint)batch.Length, batch, Marshal.SizeOf(typeof(INPUT)));
    return (int)sent / 2;
  }
}
"@

[JSynapseWin]::SetProcessDPIAware() | Out-Null

function Force-JarvisForeground([IntPtr]$h) {
  if ($h -eq [IntPtr]::Zero) { return $false }
  if ([JSynapseWin]::GetForegroundWindow() -eq $h) { return $true }
  $wasIconic = [JSynapseWin]::IsIconic($h)
  if ($wasIconic) { [JSynapseWin]::ShowWindowAsync($h, 9) | Out-Null; Start-Sleep -Milliseconds 90 }
  $attachFocus = {
    $fg = [JSynapseWin]::GetForegroundWindow()
    $p1 = 0; $p2 = 0
    $fgT = [JSynapseWin]::GetWindowThreadProcessId($fg, [ref]$p1)
    $tgT = [JSynapseWin]::GetWindowThreadProcessId($h, [ref]$p2)
    $curT = [JSynapseWin]::GetCurrentThreadId()
    $attached = @()
    foreach ($pair in @(@($fgT, $tgT), @($fgT, $curT), @($tgT, $curT))) {
      if ($pair[0] -ne 0 -and $pair[1] -ne 0 -and $pair[0] -ne $pair[1]) {
        if ([JSynapseWin]::AttachThreadInput([uint32]$pair[0], [uint32]$pair[1], $true)) { $attached += ,$pair }
      }
    }
    try {
      [JSynapseWin]::BringWindowToTop($h) | Out-Null
      [JSynapseWin]::ShowWindowAsync($h, 5) | Out-Null
      [JSynapseWin]::SetForegroundWindow($h) | Out-Null
      [JSynapseWin]::SetFocus($h) | Out-Null
    } finally {
      foreach ($pair in $attached) { [JSynapseWin]::AttachThreadInput([uint32]$pair[0], [uint32]$pair[1], $false) | Out-Null }
    }
  }
  & $attachFocus
  if ([JSynapseWin]::GetForegroundWindow() -eq $h) { return $true }
  [JSynapseWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
  [JSynapseWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 25
  & $attachFocus
  if ([JSynapseWin]::GetForegroundWindow() -eq $h) { return $true }
  [JSynapseWin]::SwitchToThisWindow($h, $true)
  Start-Sleep -Milliseconds 70
  if ([JSynapseWin]::GetForegroundWindow() -eq $h) { return $true }
  if (-not $wasIconic) {
    [JSynapseWin]::ShowWindowAsync($h, 6) | Out-Null
    Start-Sleep -Milliseconds 130
    [JSynapseWin]::ShowWindowAsync($h, 9) | Out-Null
    Start-Sleep -Milliseconds 130
    & $attachFocus
  }
  return [JSynapseWin]::GetForegroundWindow() -eq $h
}

# Warm WinRT OCR engine once
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function AwaitWinRt($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  while (-not $netTask.IsCompleted) {
    [System.Windows.Forms.Application]::DoEvents()
    Start-Sleep -Milliseconds 5
  }
  $netTask.GetAwaiter().GetResult()
}

[void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime]

$script:OcrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $script:OcrEngine) {
  try {
    $script:OcrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US'))
  } catch { }
}

$script:LastThumb = $null

. (Join-Path $PSScriptRoot 'synapse-operations.ps1')
. (Join-Path $PSScriptRoot 'synapse-controls.ps1')
. (Join-Path $PSScriptRoot 'synapse-sketch.ps1')
function Handle-UiaTree($req) {
  $hwndVal = if ($req.hwnd) { [long]$req.hwnd } else { 0 }
  $h = if ($hwndVal -gt 0) { [IntPtr]::new($hwndVal) } else { [JSynapseWin]::GetForegroundWindow() }
  if ($h -eq [IntPtr]::Zero) { return @{ ok = $true; elements = @() } }

  $root = $null
  try { $root = [System.Windows.Automation.AutomationElement]::FromHandle($h) } catch { }
  if (-not $root) { return @{ ok = $true; elements = @() } }

  $maxItems = if ($req.maxItems) { [int]$req.maxItems } else { 1200 }
  $maxDepth = if ($req.maxDepth) { [int]$req.maxDepth } else { 16 }
  # A single cache request avoids a cross-process round trip per property.
  $cache=[System.Windows.Automation.CacheRequest]::new()
  $cache.TreeFilter=[System.Windows.Automation.Automation]::ControlViewCondition
  $cache.TreeScope=[System.Windows.Automation.TreeScope]::Element
  foreach($field in 'Name','IsPassword','IsOffscreen','BoundingRectangle','ControlType','AutomationId','IsEnabled','HasKeyboardFocus'){
    $prop=$field+'Property'
    $cache.Add([System.Windows.Automation.AutomationElement]::$prop)
  }
  if($req.states){
    $cache.Add([Windows.Automation.TogglePattern]::Pattern)
    $cache.Add([Windows.Automation.SelectionItemPattern]::Pattern)
    $cache.Add([Windows.Automation.ExpandCollapsePattern]::Pattern)
    $cache.Add([Windows.Automation.ValuePattern]::Pattern)
    $cache.Add([Windows.Automation.RangeValuePattern]::Pattern)
  }
  $out = New-Object System.Collections.ArrayList

  $nav=@{tabs=0;addressMatches=$false;newTab=$false;buttons=@()}
  function Walk($el, $depth) {
    if ($depth -gt $maxDepth -or $out.Count -ge $maxItems) { return }
    try {
      $cur = if($depth -eq 0){$el.Current}else{$el.Cached}
      $name = $cur.Name
      $r = $cur.BoundingRectangle
      $type = $cur.ControlType.ProgrammaticName
      $shortType = $type.Replace('ControlType.', '')
      if($req.navigation -and $browserFrame -and !$cur.IsPassword){
        if($req.addTab -and $type -eq 'ControlType.Button' -and $name -eq 'New tab' -and $cur.IsEnabled -and !$cur.IsOffscreen){
          $nav.buttons+=$el
        }
        if($type -eq 'ControlType.TabItem'){
          $nav.tabs++
          if($name -match '^New tab(?:$| -)' -and $el.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected){$nav.newTab=$true}
        }
        if($req.domain -and $type -eq 'ControlType.Edit' -and $name -match 'Address and search bar|Address bar|Search or enter web address'){
          $url=$el.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value
          if($url -notmatch '^[a-z]+://'){$url="https://$url"}
          $uri=[Uri]$url
          if($uri.Scheme -eq 'https' -and $uri.Host -eq $req.domain){$nav.addressMatches=$true}
        }
      }
      if ($name -and !$cur.IsPassword -and -not $cur.IsOffscreen -and $r.Width -ge 2 -and $r.Height -ge 2) {
        $row = @{
          name = $name
          type = $type.Replace('ControlType.', '')
          automationId = $cur.AutomationId
          enabled = [bool]$cur.IsEnabled
          focused = [bool]$cur.HasKeyboardFocus
          x = [int][math]::Round($r.X)
          y = [int][math]::Round($r.Y)
          w = [int][math]::Round($r.Width)
          h = [int][math]::Round($r.Height)
        }
        # State reads let goal-level actions verify the actual outcome instead
        # of treating any screen change as success. Password fields never
        # expose values here.
        if($req.states){
          if($shortType -in 'Button','CheckBox','RadioButton'){
            try { $tp=$null; if($el.TryGetCachedPattern([Windows.Automation.TogglePattern]::Pattern,[ref]$tp)){ $row.toggle=$tp.Current.ToggleState.ToString() } } catch {}
          }
          if($shortType -in 'ListItem','TabItem','RadioButton','TreeItem','MenuItem','DataItem'){
            try { $sp=$null; if($el.TryGetCachedPattern([Windows.Automation.SelectionItemPattern]::Pattern,[ref]$sp)){ $row.selected=[bool]$sp.Current.IsSelected } } catch {}
          }
          if($shortType -in 'MenuItem','Button','ComboBox','ListItem','TreeItem','DataItem'){
            try { $ep=$null; if($el.TryGetCachedPattern([Windows.Automation.ExpandCollapsePattern]::Pattern,[ref]$ep)){ $row.expand=$ep.Current.ExpandCollapseState.ToString() } } catch {}
          }
          if($shortType -in 'Edit','ComboBox','Slider'){
            try { $vp=$null; if($el.TryGetCachedPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$vp)){ $val=[string]$vp.Current.Value; if($val.Length -gt 180){$val=$val.Substring(0,180)}; $row.value=$val } } catch {}
          }
          if($shortType -eq 'Slider'){
            try { $rp=$null; if($el.TryGetCachedPattern([Windows.Automation.RangeValuePattern]::Pattern,[ref]$rp)){ $row.rangeValue=[double]$rp.Current.Value; $row.rangeMin=[double]$rp.Current.Minimum; $row.rangeMax=[double]$rp.Current.Maximum } } catch {}
          }
        }
        [void]$out.Add($row)
      }
    } catch { }
    if($depth -ge $maxDepth -or $out.Count -ge $maxItems){return}
    try {
      # Collect siblings in one provider call. Never walk through a password field.
      if($cur.IsPassword -or ($browserFrame -and $cur.ControlType -eq [Windows.Automation.ControlType]::Document)){return}
      $children=$el.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition)
      foreach($child in $children){
        if($out.Count -ge $maxItems){break}
        Walk $child ($depth+1)
      }
    } catch { }
  }

  # Browser DOM and arbitrary page instructions do not belong in the native toolbar tree.
  $browserFrame=$root.Current.ClassName -like 'Chrome_WidgetWin*'
  if($browserFrame -and $req.readControls -and !$req.navigation){
    # A Chromium shell also hosts desktop app controls. Limit this pass to local read-only lookup.
    $proc=Get-Process -Id $root.Current.ProcessId -ErrorAction SilentlyContinue
    if($proc -and $proc.ProcessName -notmatch '^(chrome|msedge|brave|opera|vivaldi|chromium|arc|firefox)$'){$browserFrame=$false}
  }
  $cache.Push()
  try { Walk $root 0 } finally { $cache.Pop() }
  if($req.navigation){
    if($req.addTab){
      if($nav.tabs -lt 1 -or $nav.buttons.Count -ne 1){throw 'No unique New Tab button in this browser window.'}
      $button=$nav.buttons[0]
      $invoke=$button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
      Assert-CurrentTurn $req
      if([JSynapseWin]::GetForegroundWindow() -ne $h -or $button.Current.Name -ne 'New tab' -or !$button.Current.IsEnabled){throw 'Browser focus changed. Bring it forward and retry.'}
      $invoke.Invoke()
    }
    return @{ok=$true;tabs=$nav.tabs;addressMatches=$nav.addressMatches;newTab=$nav.newTab}
  }
  return @{ ok = $true; elements = @($out) }
}

function Handle-GetSelection {
  # Selected text in whatever app has focus. Browsers with the JARVIS debug
  # port are read directly over DevTools; this covers every other app.
  try {
    $el = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $el) { return @{ ok = $true; text = '' } }
    $tp = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$tp)) {
      $ranges = $tp.GetSelection()
      $sb = New-Object System.Text.StringBuilder
      foreach ($r in $ranges) { [void]$sb.Append($r.GetText(1500)) }
      return @{ ok = $true; text = $sb.ToString() }
    }
    return @{ ok = $true; text = '' }
  } catch {
    return @{ ok = $true; text = '' }
  }
}

function Handle-UiaFocused {
  try {
    $el = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $el) { return @{ ok = $true; focused = $null } }
    $cur = $el.Current
    $r = $cur.BoundingRectangle
    return @{
      ok = $true
      focused = @{
        name = $cur.Name
        type = $cur.ControlType.ProgrammaticName.Replace('ControlType.', '')
        automationId = $cur.AutomationId
        x = [int][math]::Round($r.X)
        y = [int][math]::Round($r.Y)
        w = [int][math]::Round($r.Width)
        h = [int][math]::Round($r.Height)
      }
    }
  } catch {
    return @{ ok = $true; focused = $null }
  }
}

function Handle-UiaInvoke($req) {
  $targetName = [string]$req.name
  $targetAutoId = [string]$req.automationId
  $hwndVal = if ($req.hwnd) { [long]$req.hwnd } else { 0 }
  $h = if ($hwndVal -gt 0) { [IntPtr]::new($hwndVal) } else { [JSynapseWin]::GetForegroundWindow() }
  if ($h -eq [IntPtr]::Zero) { return @{ ok = $false; error = 'no target window' } }

  $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
  if (-not $root) { return @{ ok = $false; error = 'no automation root' } }

  $cond = $null
  if ($targetAutoId) {
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, $targetAutoId)
  } elseif ($targetName) {
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $targetName)
  } else {
    return @{ ok = $false; error = 'name or automationId required' }
  }

  $found = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
  if (-not $found) { return @{ ok = $false; error = 'element not found' } }

  $action = if ($req.action) { [string]$req.action } else { 'invoke' }
  if ($action -eq 'value' -and $null -ne $req.value) {
    $vp = $null
    if ($found.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
      $vp.SetValue([string]$req.value)
      return @{ ok = $true; method = 'ValuePattern' }
    }
  }
  if ($action -eq 'focus') {
    $found.SetFocus()
    return @{ ok = $true; method = 'SetFocus' }
  }

  $ip = $null
  if ($found.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip)) {
    $ip.Invoke()
    return @{ ok = $true; method = 'InvokePattern' }
  }
  return @{ ok = $false; error = 'element does not support InvokePattern' }
}

function Handle-Capture($req) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $x = if ($null -ne $req.x) { [int]$req.x } else { $b.X }
  $y = if ($null -ne $req.y) { [int]$req.y } else { $b.Y }
  $w = if ($null -ne $req.w) { [int]$req.w } else { $b.Width }
  $h = if ($null -ne $req.h) { [int]$req.h } else { $b.Height }

  $target = if ($req.hwnd) { [IntPtr]::new([long]$req.hwnd) } elseif ($req.activeWindow -eq $true) { [JSynapseWin]::GetForegroundWindow() } else { [IntPtr]::Zero }
  if ($target -ne [IntPtr]::Zero) {
    $r = New-Object JSynapseWin+RECT
    if ([JSynapseWin]::GetWindowRect($target, [ref]$r)) {
      $rw = $r.Right - $r.Left
      $rh = $r.Bottom - $r.Top
      if ($rw -gt 20 -and $rh -gt 20) {
        $x = $r.Left; $y = $r.Top; $w = $rw; $h = $rh
      }
    }
  }

  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $captured = $false
  if ($target -ne [IntPtr]::Zero) {
    $pg = [System.Drawing.Graphics]::FromImage($bmp)
    $hdc = $pg.GetHdc()
    try {
      # Render the target window itself so overlapping always-on-top windows
      # (for example the Orb) cannot leak text/pixels into OCR.
      $captured = [JSynapseWin]::PrintWindow($target, $hdc, 2)
    } catch { $captured = $false }
    finally { $pg.ReleaseHdc($hdc); $pg.Dispose() }
  }
  if (-not $captured) {
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
      $g.CopyFromScreen($x, $y, 0, 0, $bmp.Size)
    } catch {
      $bmp.Dispose(); $g.Dispose()
      return @{ ok = $false; error = 'capture failed' }
    }
    $g.Dispose()
  }

  # Fast 64x36 perceptual diff score (0..255)
  $diffScore = 255.0
  $tw = 64; $th = 36
  $thumbBmp = New-Object System.Drawing.Bitmap $tw, $th
  $tg = [System.Drawing.Graphics]::FromImage($thumbBmp)
  $tg.DrawImage($bmp, 0, 0, $tw, $th)
  $curBytes = New-Object byte[] ($tw * $th)
  $idx = 0
  for ($ty = 0; $ty -lt $th; $ty++) {
    for ($tx = 0; $tx -lt $tw; $tx++) {
      $c = $thumbBmp.GetPixel($tx, $ty)
      $curBytes[$idx++] = [byte][math]::Round(0.299 * $c.R + 0.587 * $c.G + 0.114 * $c.B)
    }
  }
  $tg.Dispose(); $thumbBmp.Dispose()

  if ($null -ne $script:LastThumb -and $script:LastThumb.Length -eq $curBytes.Length) {
    $sum = 0
    for ($i = 0; $i -lt $curBytes.Length; $i++) {
      $sum += [math]::Abs([int]$curBytes[$i] - [int]$script:LastThumb[$i])
    }
    $diffScore = [math]::Round($sum / $curBytes.Length, 2)
  }
  $script:LastThumb = $curBytes

  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $b64 = [Convert]::ToBase64String($ms.ToArray())
  $bmp.Dispose(); $ms.Dispose()

  return @{
    ok = $true
    width = $w
    height = $h
    x = $x
    y = $y
    diffScore = $diffScore
    ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    png = $b64
  }
}

function Handle-Ocr($req) {
  if (-not $script:OcrEngine) { return @{ ok = $false; error = 'no OCR engine' } }
  $pngPath = [string]$req.path
  if (-not $pngPath -or -not (Test-Path -LiteralPath $pngPath)) {
    return @{ ok = $false; error = 'missing image file' }
  }
  $file = AwaitWinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($pngPath)) ([Windows.Storage.StorageFile])
  $stream = AwaitWinRt ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = AwaitWinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = AwaitWinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $result = AwaitWinRt ($script:OcrEngine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $stream.Dispose()

  $lines = New-Object System.Collections.ArrayList
  foreach ($line in $result.Lines) {
    $minX = [double]::MaxValue; $minY = [double]::MaxValue
    $maxX = 0.0; $maxY = 0.0
    $text = ''
    foreach ($w in $line.Words) {
      $r = $w.BoundingRect
      if ($r.X -lt $minX) { $minX = $r.X }
      if ($r.Y -lt $minY) { $minY = $r.Y }
      if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
      if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
      $text += $w.Text + ' '
    }
    $text = $text.Trim()
    if (-not $text) { continue }
    $x = [int][Math]::Round($minX); $y = [int][Math]::Round($minY)
    $w = [int][Math]::Round($maxX - $minX); $h = [int][Math]::Round($maxY - $minY)
    if ($w -lt 4 -or $h -lt 6) { continue }
    [void]$lines.Add(@{ name = $text; type = 'Text'; x = $x; y = $y; w = $w; h = $h })
  }
  return @{ ok = $true; elements = @($lines) }
}

[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $id = $null
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    $op = [string]$req.op
    $res = switch ($op) {
      'memory' {
        $processes=@(Get-CimInstance Win32_Process -Property Name,ProcessId,ParentProcessId,WorkingSetSize,CommandLine -OperationTimeoutSec 4)
        $groups=@{}
        foreach($p in $processes){
          $label=$p.Name -replace '\.exe$',''
          if($label -eq 'powershell' -and $p.CommandLine -match 'IAudioMeterInformation' -and $p.CommandLine -match 'AudioMeter.*|GetPeakValue'){$label='Jarvis audio meter'}
          if($label -eq 'node' -and $p.CommandLine -match 'Jarvis.*next.*start-server'){$label='Jarvis Next server'}
          if(!$groups.ContainsKey($label)){$groups[$label]=@{name=$label;bytes=[long]0;count=0}}
          $groups[$label].bytes+=[long]$p.WorkingSetSize
          $groups[$label].count++
        }
        $top=@($groups.Values|Sort-Object { $_.bytes } -Descending|Select-Object -First 15)
        @{ok=$true;groups=$top}
      }
      'sketch' { Invoke-JarvisSketch $req }
      'paint_fill' { Invoke-JarvisFill $req }
      'control' { Invoke-JarvisControl $req }
      'uia_scroll' { Invoke-JarvisScroll $req }
      'calculate' { Invoke-JarvisCalculation $req }
      'media' { Invoke-JarvisMedia $req }
      'ping' { @{ ok = $true; pong = $true } }
      'uia_tree' { Handle-UiaTree $req }
      'focus_window' {
        $h=[IntPtr]::new([long]$req.hwnd)
        $root=[Windows.Automation.AutomationElement]::FromHandle($h)
        if(!$root -or $root.Current.ProcessId -ne $req.pid){throw 'Window identity changed.'}
        Assert-CurrentTurn $req
        $ok=$true
        if([JSynapseWin]::GetForegroundWindow() -ne $h){
          $ok=Force-JarvisForeground $h
          if($ok){ try{$root.SetFocus()}catch{} }
        } else { try{$root.SetFocus()}catch{} }
        Assert-CurrentTurn $req
        if(-not $ok -or [JSynapseWin]::GetForegroundWindow() -ne $h){throw 'Could not bring the window to the foreground.'}
        @{ok=$true;foreground=[JSynapseWin]::GetForegroundWindow().ToInt64()}
      }
      'folder_roots' {
        $shell=New-Object -ComObject Shell.Application
        $roots=@{
          desktop=[Environment]::GetFolderPath('DesktopDirectory')
          documents=[Environment]::GetFolderPath('MyDocuments')
          pictures=[Environment]::GetFolderPath('MyPictures')
          music=[Environment]::GetFolderPath('MyMusic')
          videos=[Environment]::GetFolderPath('MyVideos')
        }
        try{$roots.downloads=$shell.NameSpace('shell:Downloads').Self.Path}catch{}
        $current=$null
        if($req.hwnd){
          $tabs=@($shell.Windows()|Where-Object {[long]$_.HWND -eq [long]$req.hwnd -and [IO.Path]::GetFileName($_.FullName) -eq 'explorer.exe'})
          if($tabs.Count -eq 1){try{$current=$tabs[0].Document.Folder.Self.Path}catch{}}
        }
        @{ok=$true;roots=$roots;current=$current}
      }
      'explorer_action' {
        $shell=New-Object -ComObject Shell.Application
        $handle=[long]$req.hwnd
        $tabs=@($shell.Windows()|Where-Object {[long]$_.HWND -eq $handle -and [IO.Path]::GetFileName($_.FullName) -eq 'explorer.exe'})
        if($tabs.Count -ne 1 -or $tabs[0].Document.Folder.Self.Path -ne $req.previous -or [JSynapseWin]::GetForegroundWindow().ToInt64() -ne $handle){
          throw 'Explorer changed. Select a single Explorer tab and try again.'
        }
        Assert-CurrentTurn $req
        if($req.action -eq 'back'){$tabs[0].GoBack()}
        elseif($req.action -eq 'close'){$tabs[0].Quit()}
        else{throw 'Unknown Explorer operation.'}
        @{ok=$true}
      }
      'navigate_folder' {
        $shell=New-Object -ComObject Shell.Application
        $tabs=@($shell.Windows()|Where-Object {[long]$_.HWND -eq [long]$req.hwnd -and [IO.Path]::GetFileName($_.FullName) -eq 'explorer.exe'})
        $destination=[string]$req.location
        if($tabs.Count -ne 1 -or $destination -notmatch '^[A-Za-z]:\\' -or ![IO.Directory]::Exists($destination)){
          throw 'The folder or Explorer tab is no longer available.'
        }
        if($tabs[0].Document.Folder.Self.Path -ne $req.previous -or [JSynapseWin]::GetForegroundWindow().ToInt64() -ne [long]$req.hwnd){
          throw 'The active Explorer location changed. Please retry.'
        }
        Assert-CurrentTurn $req
        $tabs[0].Navigate2($destination)
        @{ok=$true}
      }
      'folder_state' {
        $matched=@()
        $location=$req.location
        $previous=$null
        $count=0
        $shell=New-Object -ComObject Shell.Application
        foreach($item in $shell.Windows()){
          try{
            if([IO.Path]::GetFileName($item.FullName) -ne 'explorer.exe'){continue}
            if($req.hwnd -and [long]$item.HWND -eq [long]$req.hwnd){
              $count++
              $previous=$item.Document.Folder.Self.Path
            }
            if(!$location -or $item.Document.Folder.Self.Path -eq $location){$matched+=[long]$item.HWND}
          }catch{}
        }
        if($count -ne 1){$previous=$null}
        @{ok=$true;handles=$matched;location=$location;previous=$previous;foreground=[JSynapseWin]::GetForegroundWindow().ToInt64()}
      }
      'uia_focused' { Handle-UiaFocused }
      'get_selection' { Handle-GetSelection }
      'uia_invoke' { Handle-UiaInvoke $req }
      'capture' { Handle-Capture $req }
      'ocr' { Handle-Ocr $req }
      'foreground_window' {
        $h=[JSynapseWin]::GetForegroundWindow()
        $title=''; $proc=''
        try { $title=[System.Windows.Automation.AutomationElement]::FromHandle($h).Current.Name } catch {}
        try { $procId=0; [void][JSynapseWin]::GetWindowThreadProcessId($h,[ref]$procId); $proc=[string](Get-Process -Id $procId -ErrorAction SilentlyContinue).ProcessName } catch {}
        @{ ok = $true; hwnd = $h.ToInt64(); title = $title; process = $proc }
      }
      'paste_to_window' {
        $h=[IntPtr]::new([long]$req.hwnd)
        $txt=[string]$req.text
        $cursor = ($req.cursor -eq $true)
        $back=0
        if($cursor -and $req.backspaces){
          try { $back=[int]$req.backspaces } catch { $back=0 }
          if($back -lt 0){ $back=0 }
          if($back -gt 400){ $back=400 }
        }
        if($h -eq [IntPtr]::Zero -or (!$txt -and $back -le 0)){ throw 'Nothing to paste.' }
        $tpid=0; [void][JSynapseWin]::GetWindowThreadProcessId($h,[ref]$tpid)
        $tproc=[string](Get-Process -Id $tpid -ErrorAction SilentlyContinue).ProcessName
        $isJarvis = $tproc -match '^(?:electron|jarvis.*)$'
        if($isJarvis -and -not $cursor){
          @{ ok=$false; copied=$false; error='I will not paste into Jarvis itself. The result is on your clipboard — press Ctrl+V.' }
        } else {
          # Find the focused control. UIA can be blind to Chromium/Electron
          # content (it reports the window or a pane instead of the input), so
          # for explicit cursor typing (phone dictation) any control that is not
          # clearly a non-text widget is accepted. For "Insert back" the focus
          # must be a real text field that also holds the copied text as its
          # selection, so the text cannot land in an unrelated box.
          $editable=$false; $sel=''; $ctype=''
          try {
            $el=[System.Windows.Automation.AutomationElement]::FocusedElement
            if($el){
              $ctype=$el.Current.ControlType.ProgrammaticName.Replace('ControlType.','')
              $sameProc = ($el.Current.ProcessId -eq $tpid)
              if($ctype -eq 'Edit' -or $ctype -eq 'Document'){
                if($cursor -or $sameProc){
                  $editable=$true
                  if($sameProc){
                    $tp=$null
                    if($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern,[ref]$tp)){
                      try{
                        $sb=New-Object System.Text.StringBuilder
                        foreach($r in $tp.GetSelection()){ [void]$sb.Append($r.GetText(4000)) }
                        $sel=$sb.ToString()
                      }catch{}
                    }
                  }
                }
              }
            }
          }catch{}
          if($cursor){
            # Terminals, Chromium and Electron report their focused input as
            # Text, Pane, Window or Custom, so the control type cannot be used
            # to decide. The user explicitly asked to type at the cursor, so
            # send the keystrokes to whatever window is in front. Plain text
            # only lands where the app accepts typing; other controls ignore it.
            $ok=$true
            if([JSynapseWin]::GetForegroundWindow() -ne $h){ $ok=Force-JarvisForeground $h }
            if(-not $ok){
              @{ ok=$false; copied=$false; error='I could not switch to that app. Focus the text field on the laptop and try again.' }
            } else {
              Start-Sleep -Milliseconds 160
              if($back -gt 0){ [void][JSynapseWin]::Backspace($back); Start-Sleep -Milliseconds 30 }
              $typed=0
              if($txt){ $typed=[JSynapseWin]::TypeUnicode($txt) }
              Start-Sleep -Milliseconds 80
              if($txt -and $typed -le 0){
                @{ ok=$false; copied=$false; error='I could not type there. Focus a normal text field on the laptop and try again.' }
              } elseif(!$txt -and $back -le 0){
                @{ ok=$false; copied=$false; error='Nothing to type.' }
              } else {
                @{ ok=$true; method='typed'; chars=$typed; backspaces=$back }
              }
            }
          } else {
            $orig=[string]$req.original
            $clean={ param($s) (($s -replace '\s+',' ').Trim().ToLower()) }
            $o=& $clean $orig; $s=& $clean $sel
            $allowed= [bool]($editable -and $o -and $s -and ($s -eq $o -or $s.Contains($o) -or $o.Contains($s)))
            if(-not $allowed){
              $msg=if(-not $editable){'I can''t insert here — no typing field has focus. The result is on your clipboard — press Ctrl+V.'}else{'I can''t insert here — the copied text is not selected in a typing field. The result is on your clipboard — press Ctrl+V.'}
              @{ ok=$false; copied=$true; error=$msg }
            } else {
              [System.Windows.Forms.Clipboard]::SetDataObject($txt, $true, 5, 20)
              $ok=$true
              if([JSynapseWin]::GetForegroundWindow() -ne $h){ $ok=Force-JarvisForeground $h }
              if(-not $ok){
                @{ ok = $false; copied = $true; error = 'I could not switch back to that app. The result is on your clipboard — press Ctrl+V.' }
              } else {
                Start-Sleep -Milliseconds 160
                [JSynapseWin]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
                Start-Sleep -Milliseconds 20
                [JSynapseWin]::keybd_event(0x56, 0, 0, [UIntPtr]::Zero)
                Start-Sleep -Milliseconds 20
                [JSynapseWin]::keybd_event(0x56, 0, 2, [UIntPtr]::Zero)
                Start-Sleep -Milliseconds 20
                [JSynapseWin]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
                Start-Sleep -Milliseconds 60
                @{ ok = $true }
              }
            }
          }
        }
      }
      'clipboard_set' {
        [System.Windows.Forms.Clipboard]::SetDataObject([string]$req.text, $true, 15, 30)
        @{ ok = $true }
      }
      'clipboard_get' {
        $t = [System.Windows.Forms.Clipboard]::GetText()
        @{ ok = $true; text = $t }
      }
      'clipboard_get_all' {
        $kind = 'none'; $data = ''; $mime = ''
        for ($i = 0; $i -lt 4; $i++) {
          try {
            if ([System.Windows.Forms.Clipboard]::ContainsText()) {
              $t = [System.Windows.Forms.Clipboard]::GetText()
              if ($t) { $kind = 'text'; $data = $t; break }
            }
            if ([System.Windows.Forms.Clipboard]::ContainsImage()) {
              $img = [System.Windows.Forms.Clipboard]::GetImage()
              if ($img) {
                $ms = [System.IO.MemoryStream]::new()
                try {
                  $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
                  $data = [Convert]::ToBase64String($ms.ToArray())
                  $kind = 'image'; $mime = 'image/png'
                } finally { $ms.Dispose(); $img.Dispose() }
                break
              }
            }
            break
          } catch { Start-Sleep -Milliseconds 40 }
        }
        @{ ok = $true; kind = $kind; data = $data; mime = $mime }
      }
      'clipboard_set_image' {
        $bytes = [Convert]::FromBase64String([string]$req.data)
        $ms = [System.IO.MemoryStream]::new($bytes)
        $img = [System.Drawing.Image]::FromStream($ms)
        $bmp = New-Object System.Drawing.Bitmap($img)
        try {
          [System.Windows.Forms.Clipboard]::SetDataObject($bmp, $true, 15, 30)
        } finally { $bmp.Dispose(); $img.Dispose(); $ms.Dispose() }
        @{ ok = $true }
      }
      'quit' { break }
      default { @{ ok = $false; error = "unknown op: $op" } }
    }
    if ($op -eq 'quit') { break }
    $res.id = $id
    [Console]::Out.WriteLine(($res | ConvertTo-Json -Compress -Depth 5))
    [Console]::Out.Flush()
  } catch {
    $errObj = @{ id = $id; ok = $false; error = $_.Exception.Message }
    [Console]::Out.WriteLine(($errObj | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
  }
}
