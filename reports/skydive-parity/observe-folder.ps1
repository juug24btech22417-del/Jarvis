param([long]$Window)
# Return only labels for the approved test targets. Never record personal paths.
$shell=New-Object -ComObject Shell.Application
$desktop=[Environment]::GetFolderPath('DesktopDirectory')
$downloads=$shell.NameSpace('shell:Downloads').Self.Path
foreach($item in $shell.Windows()){
  if([long]$item.HWND -ne $Window -or [IO.Path]::GetFileName($item.FullName) -ne 'explorer.exe'){continue}
  $path=$item.Document.Folder.Self.Path
  if($path -eq $desktop){'Desktop'}
  elseif($path -eq (Join-Path $desktop 'Jarvis files')){'Jarvis files'}
  elseif($path -eq $downloads){'Downloads'}
  elseif($path -eq (Join-Path $desktop 'Cobalt Meadow 4837')){'Cobalt Meadow 4837'}
  elseif($path -eq (Join-Path $desktop 'Cobalt Meadow 4837\Spring pack')){'Spring pack'}
  elseif($path -eq (Join-Path $desktop 'Marigold 7215')){'Marigold 7215'}
  elseif($path -eq (Join-Path $desktop 'Marigold 7215\Orbit')){'Orbit'}
  else{'Other Explorer location'}
}
