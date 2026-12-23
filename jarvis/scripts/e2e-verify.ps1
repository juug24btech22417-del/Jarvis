param(
  [Parameter(Mandatory=$true)][long]$Hwnd,
  [Parameter(Mandatory=$true)][string]$Mode,
  [string]$Name = "",
  [string]$Value = ""
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms, System.Runtime.InteropServices.WindowsRuntime
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class E2EVerifyWin {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
[E2EVerifyWin]::SetProcessDPIAware() | Out-Null
function Visible($el) {
  try { $c = $el.Current; return (-not $c.IsOffscreen) -and (-not $c.IsPassword) } catch { return $false }
}
try {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new($Hwnd))
  if (-not $root) { @{ ok = $false; error = "no root" } | ConvertTo-Json -Compress; exit 0 }
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  switch ($Mode) {
    "exists" {
      $found = $false
      foreach ($el in $all) {
        if (-not (Visible $el)) { continue }
        try {
          $c = $el.Current
          if ($c.Name -match $Name) { $found = $true; break }
        } catch {}
      }
      @{ ok = $true; exists = $found } | ConvertTo-Json -Compress
    }
    "value" {
      $result = $null
      foreach ($el in $all) {
        if (-not (Visible $el)) { continue }
        try {
          $c = $el.Current
          if ($c.ControlType.ProgrammaticName -notmatch "Edit|ComboBox") { continue }
          if ($Name -and $c.Name -notmatch $Name) { continue }
          $vp = $null
          if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
            $result = @{ name = $c.Name; value = [string]$vp.Current.Value }
            break
          }
        } catch {}
      }
      if ($null -eq $result) { @{ ok = $true; found = $false } | ConvertTo-Json -Compress }
      else { @{ ok = $true; found = $true; name = $result.name; value = $result.value } | ConvertTo-Json -Compress }
    }
    "selected" {
      $result = $null
      foreach ($el in $all) {
        if (-not (Visible $el)) { continue }
        try {
          $c = $el.Current
          if ($c.Name -ne $Name) { continue }
          if ($c.ControlType.ProgrammaticName -notmatch "TabItem|ListItem|TreeItem") { continue }
          $sp = $null
          if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sp)) {
            $result = @{ exists = $true; selected = [bool]$sp.Current.IsSelected; type = $c.ControlType.ProgrammaticName.Replace("ControlType.", "") }
            break
          }
        } catch {}
      }
      if ($null -eq $result) { @{ ok = $true; exists = $false; selected = $false } | ConvertTo-Json -Compress }
      else { @{ ok = $true; exists = $result.exists; selected = $result.selected; type = $result.type } | ConvertTo-Json -Compress }
    }
    "focused" {
      $f = [System.Windows.Automation.AutomationElement]::FocusedElement
      if (-not $f) { @{ ok = $true; exists = $false } | ConvertTo-Json -Compress }
      else {
        $c = $f.Current
        @{ ok = $true; exists = $true; name = $c.Name; type = $c.ControlType.ProgrammaticName.Replace("ControlType.", "") } | ConvertTo-Json -Compress
      }
    }
    "toggle" {
      $result = $null
      foreach ($el in $all) {
        if (-not (Visible $el)) { continue }
        try {
          $c = $el.Current
          if ($c.Name -ne $Name) { continue }
          $tp = $null
          if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tp)) {
            $result = @{ exists = $true; state = $tp.Current.ToggleState.ToString(); type = $c.ControlType.ProgrammaticName.Replace("ControlType.", "") }
            break
          }
        } catch {}
      }
      if ($null -eq $result) { @{ ok = $true; exists = $false } | ConvertTo-Json -Compress }
      else { @{ ok = $true; exists = $result.exists; state = $result.state; type = $result.type } | ConvertTo-Json -Compress }
    }
    "expanded" {
      $result = $null
      foreach ($el in $all) {
        if (-not (Visible $el)) { continue }
        try {
          $c = $el.Current
          if ($c.Name -ne $Name) { continue }
          $ep = $null
          if ($el.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$ep)) {
            $result = @{ exists = $true; state = $ep.Current.ExpandCollapseState.ToString(); type = $c.ControlType.ProgrammaticName.Replace("ControlType.", "") }
            break
          }
        } catch {}
      }
      if ($null -eq $result) { @{ ok = $true; exists = $false } | ConvertTo-Json -Compress }
      else { @{ ok = $true; exists = $result.exists; state = $result.state; type = $result.type } | ConvertTo-Json -Compress }
    }
    "scrollpercent" {
      $values = @()
      foreach ($el in $all) {
        try {
          $sp = $null
          if ($el.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$sp)) {
            $cur = $sp.Current
            if ($cur.VerticallyScrollable -or $cur.HorizontallyScrollable) {
              $values += @{ vertical = [double]$cur.VerticalScrollPercent; horizontal = [double]$cur.HorizontalScrollPercent; view = [double]$cur.VerticalViewSize }
            }
          }
        } catch {}
      }
      @{ ok = $true; count = $values.Count; values = $values } | ConvertTo-Json -Compress -Depth 4
    }
    "thumb" {
      $r = New-Object E2EVerifyWin+RECT
      if (-not [E2EVerifyWin]::GetWindowRect([IntPtr]::new($Hwnd), [ref]$r)) { @{ ok = $false; error = "no rect" } | ConvertTo-Json -Compress; exit 0 }
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $left = [Math]::Max($r.Left, $b.Left); $top = [Math]::Max($r.Top, $b.Top)
      $right = [Math]::Min($r.Right, $b.Right); $bottom = [Math]::Min($r.Bottom, $b.Bottom)
      $w = $right - $left; $h = $bottom - $top
      if ($w -lt 40 -or $h -lt 40) { @{ ok = $false; error = "window too small" } | ConvertTo-Json -Compress; exit 0 }
      $bmp = New-Object System.Drawing.Bitmap $w, $h
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.CopyFromScreen($left, $top, 0, 0, $bmp.Size)
      $g.Dispose()
      $tw = 64; $th = 36
      $thumb = New-Object System.Drawing.Bitmap $tw, $th
      $tg = [System.Drawing.Graphics]::FromImage($thumb)
      $tg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
      $tg.DrawImage($bmp, 0, 0, $tw, $th)
      $tg.Dispose(); $bmp.Dispose()
      $bytes = @()
      for ($y = 0; $y -lt $th; $y++) {
        for ($x = 0; $x -lt $tw; $x++) {
          $c = $thumb.GetPixel($x, $y)
          $bytes += [int][math]::Round(0.299 * $c.R + 0.587 * $c.G + 0.114 * $c.B)
        }
      }
      $thumb.Dispose()
      @{ ok = $true; bytes = $bytes } | ConvertTo-Json -Compress
    }
    default { @{ ok = $false; error = "unknown mode" } | ConvertTo-Json -Compress }
  }
} catch {
  @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
}
