param([Parameter(Mandatory = $true)][string]$Png)

# Offline text detection with the OCR engine that ships with Windows.
#
# Why: a browser with renderer accessibility off (Chromium turns it off when no
# assistive client is attached), a game, a canvas app — none of them publish
# controls to UI Automation, and the vision APIs are often rate-limited. Windows
# can still read the pixels locally, for free, with no key and no network.
#
# Output: one line per recognised text line, "<x>|<y>|<w>|<h>|<text>", in screen
# pixels. Words are grouped by their OCR line so "Sign In" stays one target.

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}

[void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime]

$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $engine) {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US'))
}
if (-not $engine) { Write-Output 'NO_ENGINE'; exit 0 }

$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Png)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])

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
  $text = $text -replace '\|', ' '
  $x = [int][Math]::Round($minX); $y = [int][Math]::Round($minY)
  $w = [int][Math]::Round($maxX - $minX); $h = [int][Math]::Round($maxY - $minY)
  if ($w -lt 4 -or $h -lt 6) { continue }
  Write-Output "$x|$y|$w|$h|$text"
}
