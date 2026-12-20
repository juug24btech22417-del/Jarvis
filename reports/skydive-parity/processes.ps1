$groups=@{}
foreach($p in (Get-CimInstance Win32_Process -Property Name,ProcessId,CommandLine,WorkingSetSize)){
  $name=$p.Name -replace '\.exe$',''
  if($name -eq 'powershell' -and $p.CommandLine -match 'IAudioMeterInformation' -and $p.CommandLine -match 'GetPeakValue'){$name='Jarvis audio meter'}
  if($name -eq 'node' -and $p.CommandLine -match 'Jarvis.*next.*start-server'){$name='Jarvis Next server'}
  $groups[$name]+=[long]$p.WorkingSetSize
}
$groups.GetEnumerator()|Sort-Object Value -Descending|Select-Object -First 6 Name,@{n='MiB';e={[int]($_.Value/1mb)}}|ConvertTo-Json -Compress
