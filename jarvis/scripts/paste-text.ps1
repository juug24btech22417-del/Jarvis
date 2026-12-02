param(
  [Parameter(Mandatory = $true)][string]$File,
  [int]$Chunk = 260,
  [int]$GapMs = 70
)

# Stream text into the focused window as a series of REAL pastes.
#
# Why not keystrokes: Electron editors (VS Code) ignore synthetic unicode
# KEYEVENTF input, and editors with auto-pairing corrupt typed brackets. Paste
# events are accepted everywhere, arrive exactly as written, and — because they
# are sent in chunks — the text still appears progressively, like typing.

Add-Type -AssemblyName System.Windows.Forms

$text = Get-Content -Raw -LiteralPath $File
if ($null -eq $text) { exit 0 }

for ($i = 0; $i -lt $text.Length; $i += $Chunk) {
  $len = [Math]::Min($Chunk, $text.Length - $i)
  $piece = $text.Substring($i, $len)
  Set-Clipboard -Value $piece
  Start-Sleep -Milliseconds 12
  [System.Windows.Forms.SendKeys]::SendWait("^v")
  Start-Sleep -Milliseconds $GapMs
}

Write-Output "PASTED"
