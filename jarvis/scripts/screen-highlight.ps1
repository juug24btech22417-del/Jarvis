param(
  [int]$X = 0,
  [int]$Y = 0,
  [int]$W = 120,
  [int]$H = 60,
  [string]$Label = "",
  [int]$Ms = 4000,
  [string]$Color = "#8DE3FF",
  [long]$TargetWindow = 0,
  [string]$Identity = "",
  [string]$Epoch = ""
)

# A one-shot, always-on-top, CLICK-THROUGH highlight ring.
#
# JARVIS spawns this with a target's real screen rectangle before telling the
# user "click here", then it removes itself. It is a separate process on
# purpose: nothing in the main app has to know about windows, DPI or WPF, and
# the ring can never steal focus or intercept a click meant for the app
# underneath.
#
# Geometry is applied with SetWindowPos in PHYSICAL pixels. WPF's Left/Width are
# device-independent units, and on a 125% display a window placed that way lands
# ~25% away from the control it is supposed to point at (measured: a ring asked
# for 290,290 appeared at 364,364). Positioning the HWND directly is exact at
# any scaling, and the content is stretched so no size maths is needed.

Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class JarvisHL {
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr w);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
}
"@

if ($TargetWindow) {
  $ErrorActionPreference='Stop'
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
  $expected=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Identity)) | ConvertFrom-Json
  $flag=Join-Path $env:TEMP 'jarvis-synapse-stop.flag'
  function Read-Anchor {
    if([JarvisHL]::IsIconic([IntPtr]::new($TargetWindow)) -or [JarvisHL]::GetForegroundWindow().ToInt64() -ne $TargetWindow -or [IO.File]::Exists($flag)){return}
    $now=if([IO.File]::Exists("$flag.epoch")){[IO.File]::ReadAllText("$flag.epoch")}else{""}
    if("e$now" -ne $Epoch){return}
    $cur=$anchor.Current
    if($cur.IsOffscreen -or !$cur.IsEnabled -or $cur.IsPassword -or $cur.Name -cne $expected.name -or $cur.ControlType.ProgrammaticName -ne "ControlType.$($expected.type)"){return}
    $b=$cur.BoundingRectangle
    if(!$b.IsEmpty -and $b.Width -gt 0 -and $b.Height -gt 0){return $b}
  }
  $point=[System.Windows.Point]::new($X+$W/2,$Y+$H/2)
  $anchor=[Windows.Automation.AutomationElement]::FromPoint($point)
  $rect=Read-Anchor
  if(!$rect -or !$rect.Contains($point)){exit 2}
  $parent=$anchor
  for($i=0;$i -lt 24 -and $parent;$i++){
    if($parent.Current.NativeWindowHandle -eq $TargetWindow){break}
    $parent=[Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($parent)
  }
  if(!$parent -or $parent.Current.NativeWindowHandle -ne $TargetWindow){exit 2}
}

$win = New-Object System.Windows.Window
$win.ShowActivated=$false
$win.WindowStyle = 'None'
$win.AllowsTransparency = $true
$win.Background = 'Transparent'
$win.ShowInTaskbar = $false
$win.Topmost = $true
$win.ResizeMode = 'NoResize'
$win.WindowStartupLocation = 'Manual'
$win.Left = 0
$win.Top = 0
$win.Width = 40
$win.Height = 40

$accent = [System.Windows.Media.ColorConverter]::ConvertFromString($Color)
$brush = New-Object System.Windows.Media.SolidColorBrush($accent)
$fill = New-Object System.Windows.Media.SolidColorBrush($accent)
$fill.Opacity = 0.12

$border = New-Object System.Windows.Controls.Border
$border.BorderThickness = 3
$border.CornerRadius = 10
$border.BorderBrush = $brush
$border.Background = $fill

$grid = New-Object System.Windows.Controls.Grid
$grid.Children.Add($border) | Out-Null

if ($Label -ne "") {
  $tb = New-Object System.Windows.Controls.TextBlock
  $tb.Text = $Label
  $tb.FontSize = 13
  $tb.FontWeight = 'SemiBold'
  $tb.Foreground = New-Object System.Windows.Media.SolidColorBrush([System.Windows.Media.Colors]::White)
  $tb.Background = New-Object System.Windows.Media.SolidColorBrush($accent)
  $tb.Padding = New-Object System.Windows.Thickness(6, 2, 6, 2)
  $tb.Margin = New-Object System.Windows.Thickness(8, 8, 0, 0)
  $tb.HorizontalAlignment = 'Left'
  $tb.VerticalAlignment = 'Top'
  $grid.Children.Add($tb) | Out-Null
}

$win.Content = $grid
$win.Show() | Out-Null

# Click-through + never take focus.
$helper = New-Object System.Windows.Interop.WindowInteropHelper($win)
$hwnd = $helper.Handle
$style = [JarvisHL]::GetWindowLong($hwnd, -20)
[JarvisHL]::SetWindowLong($hwnd, -20, ($style -bor 0x20 -bor 0x08000000)) | Out-Null

# Physical pixels: pad the control so the ring sits just outside it.
$pad = 10
$SWP_NOACTIVATE = 0x0010
$SWP_SHOWWINDOW = 0x0040
$after = [IntPtr]::new(-1) # HWND_TOPMOST
[JarvisHL]::SetWindowPos(
  $hwnd, $after,
  ($X - $pad), ($Y - $pad),
  [Math]::Max(24, $W + 2 * $pad), [Math]::Max(24, $H + 2 * $pad),
  ($SWP_NOACTIVATE -bor $SWP_SHOWWINDOW)
) | Out-Null

$global:jarvisHLWin = $win
$global:jarvisHLTimer = New-Object System.Windows.Threading.DispatcherTimer
$global:jarvisHLTimer.Interval = [TimeSpan]::FromMilliseconds([Math]::Max(300, $Ms))
$global:jarvisHLTimer.Add_Tick({
  $global:jarvisHLTimer.Stop()
  try { $global:jarvisHLWin.Close() } catch { }
  [System.Windows.Threading.Dispatcher]::CurrentDispatcher.InvokeShutdown()
})
if($TargetWindow){
  $tracker=New-Object System.Windows.Threading.DispatcherTimer
  $tracker.Interval=[TimeSpan]::FromMilliseconds(90)
  $tracker.Add_Tick({
    try{
      $b=Read-Anchor
      if(!$b){throw 'Target changed'}
      [void][JarvisHL]::SetWindowPos($hwnd,$after,[int]$b.X-$pad,[int]$b.Y-$pad,[int]$b.Width+2*$pad,[int]$b.Height+2*$pad,$SWP_NOACTIVATE)
    }catch{
      $tracker.Stop()
      $win.Close()
      [System.Windows.Threading.Dispatcher]::CurrentDispatcher.InvokeShutdown()
    }
  })
  $tracker.Start()
  [Console]::WriteLine('ANCHOR_READY')
}
$global:jarvisHLTimer.Start()
[System.Windows.Threading.Dispatcher]::Run()
