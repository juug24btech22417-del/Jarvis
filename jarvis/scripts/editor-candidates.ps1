param([string]$Ext = ".ts")

# Ask Windows which applications can open this kind of file.
#
# Explorer keeps a per-extension "Open with" list, and every registered app has
# a launch command under HKCR\Applications. Reading both is how JARVIS finds the
# editor the user actually installed without carrying a table of application
# names. Packaged-app ids (they contain "!") are skipped because they cannot be
# launched with a file path; interpreters are filtered by the caller.
#
# Output is one line per app: "<ext>|<exe name>|<launch command>|<running 1|0>"
# The caller ranks them: an app that is already running, or that Windows lists
# for several text formats, is a better editor than one listed once.

$exts = @($Ext, '.txt', '.py', '.js', '.md')
$running = @(Get-Process -ErrorAction SilentlyContinue | Select-Object -ExpandProperty ProcessName)
$seen = @{}
foreach ($e in $exts) {
  $key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\$e\OpenWithList"
  $values = Get-ItemProperty $key -ErrorAction SilentlyContinue
  if (-not $values) { continue }
  foreach ($prop in $values.PSObject.Properties) {
    if ($prop.Name -notmatch '^[a-z]$') { continue }
    $name = [string]$prop.Value
    if (-not $name -or $name -match '!') { continue }
    $dedupe = "$($e.ToLowerInvariant())|$($name.ToLowerInvariant())"
    if ($seen.ContainsKey($dedupe)) { continue }
    $seen[$dedupe] = $true
    $cmd = (Get-ItemProperty "Registry::HKEY_CLASSES_ROOT\Applications\$name\shell\open\command" -ErrorAction SilentlyContinue).'(default)'
    $base = [System.IO.Path]::GetFileNameWithoutExtension($name)
    $isRunning = if ($running -contains $base) { 1 } else { 0 }
    Write-Output "$e|$name|$cmd|$isRunning"
  }
}
