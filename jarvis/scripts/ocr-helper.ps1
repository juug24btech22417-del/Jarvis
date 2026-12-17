# Persistent warm MTA Windows OCR helper.
# WinRT OcrEngine.RecognizeAsync deadlocks in STA apartments; running a
# dedicated MTA PowerShell host keeps WinRT OCR warm without spawning per call.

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

$script:Engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $script:Engine) {
  $script:Engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US'))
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
    if ($req.op -eq 'quit') { break }
    if ($req.op -eq 'ping') {
      [Console]::Out.WriteLine((@{ id = $id; ok = $true; pong = $true } | ConvertTo-Json -Compress))
      [Console]::Out.Flush()
      continue
    }
    if (-not $script:Engine) {
      [Console]::Out.WriteLine((@{ id = $id; ok = $false; error = 'no OCR engine' } | ConvertTo-Json -Compress))
      [Console]::Out.Flush()
      continue
    }
    $pngPath = [string]$req.path
    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($pngPath)) ([Windows.Storage.StorageFile])
    $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await ($script:Engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $stream.Dispose()

    $elements = New-Object System.Collections.ArrayList
    foreach ($l in $result.Lines) {
      $minX = [double]::MaxValue; $minY = [double]::MaxValue
      $maxX = 0.0; $maxY = 0.0
      $text = ''
      foreach ($w in $l.Words) {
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
      [void]$elements.Add(@{ name = $text; type = 'Text'; x = $x; y = $y; w = $w; h = $h })
    }
    [Console]::Out.WriteLine((@{ id = $id; ok = $true; elements = @($elements) } | ConvertTo-Json -Compress -Depth 4))
    [Console]::Out.Flush()
  } catch {
    [Console]::Out.WriteLine((@{ id = $id; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
  }
}
