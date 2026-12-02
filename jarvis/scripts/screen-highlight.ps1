param(
  [int]$X = 0,
  [int]$Y = 0,
  [int]$W = 120,
  [int]$H = 60,
  [string]$Label = "",
  [int]$Ms = 4000,
  [string]$Color = "#8DE3FF"
)

# A one-shot, always-on-top, CLICK-THROUGH highlight ring.
#
# JARVIS spawns this with a target's real screen rectangle before telling the
# user "click here", then it removes itself. It is a separate process on
# purpose: nothing in the main app has to know about windows, DPI or WPF, and
# the ring can never steal focus or intercept a click meant for the app
# underneath.

Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class JarvisHL {
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
}
"@

# Screen pixels -> WPF device-independent units (125%/150% scaling would put
# the ring in the wrong place otherwise).
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$dipW = [System.Windows.SystemParameters]::PrimaryScreenWidth
$scale = if ($dipW -gt 0) { $bounds.Width / $dipW } else { 1 }
if ($scale -le 0) { $scale = 1 }

$pad = 10
$dipX = ($X - $pad) / $scale
$dipY = ($Y - $pad) / $scale
$dipW2 = ($W + 2 * $pad) / $scale
$dipH2 = ($H + 2 * $pad) / $scale

$win = New-Object System.Windows.Window
$win.WindowStyle = 'None'
$win.AllowsTransparency = $true
$win.Background = 'Transparent'
$win.ShowInTaskbar = $false
$win.Topmost = $true
$win.ResizeMode = 'NoResize'
$win.Left = $dipX
$win.Top = $dipY
$win.Width = [Math]::Max(20, $dipW2)
$win.Height = [Math]::Max(20, $dipH2)

$accent = [System.Windows.Media.ColorConverter]::ConvertFromString($Color)

$canvas = New-Object System.Windows.Controls.Canvas
$canvas.Width = $win.Width
$canvas.Height = $win.Height

$ring = New-Object System.Windows.Shapes.Rectangle
$ring.Width = [Math]::Max(10, $win.Width - 2)
$ring.Height = [Math]::Max(10, $win.Height - 2)
$ring.RadiusX = 10
$ring.RadiusY = 10
$ring.StrokeThickness = 3
$ring.Stroke = New-Object System.Windows.Media.SolidColorBrush($accent)
$ring.Fill = New-Object System.Windows.Media.SolidColorBrush($accent)
$ring.Fill.Opacity = 0.12
[System.Windows.Controls.Canvas]::SetLeft($ring, 1)
[System.Windows.Controls.Canvas]::SetTop($ring, 1)
$canvas.Children.Add($ring) | Out-Null

if ($Label -ne "") {
  $tb = New-Object System.Windows.Controls.TextBlock
  $tb.Text = $Label
  $tb.FontSize = 13
  $tb.FontWeight = 'SemiBold'
  $tb.Foreground = New-Object System.Windows.Media.SolidColorBrush([System.Windows.Media.Colors]::White)
  $tb.Background = New-Object System.Windows.Media.SolidColorBrush($accent)
  $tb.Padding = New-Object System.Windows.Thickness(6, 2, 6, 2)
  [System.Windows.Controls.Canvas]::SetLeft($tb, 6)
  [System.Windows.Controls.Canvas]::SetTop($tb, 6)
  $canvas.Children.Add($tb) | Out-Null
}

$win.Content = $canvas
$win.Show() | Out-Null

# WS_EX_TRANSPARENT (0x20) — clicks pass straight through.
# WS_EX_NOACTIVATE (0x08000000) — never takes focus from the user's app.
$helper = New-Object System.Windows.Interop.WindowInteropHelper($win)
$hwnd = $helper.Handle
$style = [JarvisHL]::GetWindowLong($hwnd, -20)
[JarvisHL]::SetWindowLong($hwnd, -20, $style -bor 0x20 -bor 0x08000000) | Out-Null

$global:jarvisHLWin = $win
$global:jarvisHLTimer = New-Object System.Windows.Threading.DispatcherTimer
$global:jarvisHLTimer.Interval = [TimeSpan]::FromMilliseconds($Ms)
$global:jarvisHLTimer.Add_Tick({
  $global:jarvisHLTimer.Stop()
  $global:jarvisHLWin.Close()
})
$global:jarvisHLTimer.Start()
[void]$win.ShowDialog()
