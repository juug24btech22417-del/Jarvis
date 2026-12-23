param(
  [Parameter(Mandatory=$true)][long]$Hwnd,
  [Parameter(Mandatory=$true)][string]$Mode,
  [string]$Name = ""
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
function Visible($el) {
  try { $c = $el.Current; return (-not $c.IsOffscreen) -and (-not $c.IsPassword) } catch { return $false }
}
try {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new($Hwnd))
  if (-not $root) { @{ ok = $false; error = "no root" } | ConvertTo-Json -Compress -Depth 5; exit 0 }
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  if ($Mode -eq "snapshot") {
    $items = @(); $counts = @{}
    foreach ($el in $all) {
      if (-not (Visible $el)) { continue }
      try {
        $c = $el.Current
        $type = $c.ControlType.ProgrammaticName.Replace("ControlType.", "")
        if ($type -eq "Window") { continue }
        $counts[$type] = 1 + [int]($counts[$type])
        $sel = $false; $exp = $null; $tog = $null; $val = $null
        $sp = $null; if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sp)) { try { $sel = [bool]$sp.Current.IsSelected } catch {} }
        $ep = $null; if ($el.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$ep)) { try { $exp = [string]$ep.Current.ExpandCollapseState } catch {} }
        $tp = $null; if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$tp)) { try { $tog = [string]$tp.Current.ToggleState } catch {} }
        $vp = $null; if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) { try { $val = [string]$vp.Current.Value } catch {} }
        if (($c.Name -or $val) -and $items.Count -lt 450) {
          $items += @{ type = $type; name = [string]$c.Name; selected = $sel; expanded = $exp; toggle = $tog; value = if ($val) { $val.Substring(0, [Math]::Min(300, $val.Length)) } else { $null } }
        }
      } catch {}
    }
    @{ ok = $true; title = [string]$root.Current.Name; counts = $counts; items = $items } | ConvertTo-Json -Compress -Depth 5
  } elseif ($Mode -eq "invoke") {
    $done = $false
    foreach ($el in $all) {
      if (-not (Visible $el)) { continue }
      try {
        $c = $el.Current
        if ($c.ControlType.ProgrammaticName -ne "ControlType.Button") { continue }
        if ($c.Name -notmatch $Name) { continue }
        $ip = $null
        if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip)) { $ip.Invoke(); $done = $true; break }
      } catch {}
    }
    @{ ok = $done; invoked = $done } | ConvertTo-Json -Compress
  } elseif ($Mode -eq "exists") {
    $found = $false
    foreach ($el in $all) {
      if (-not (Visible $el)) { continue }
      try { if ($el.Current.Name -match $Name) { $found = $true; break } } catch {}
    }
    @{ ok = $true; exists = $found } | ConvertTo-Json -Compress
  } else { @{ ok = $false; error = "unknown mode" } | ConvertTo-Json -Compress }
} catch {
  @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
}
