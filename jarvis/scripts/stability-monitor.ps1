param([int]$Seconds = 240, [string]$Out = "stability-monitor.log", [int]$Port = 3077)
$end = (Get-Date).AddSeconds($Seconds)
$samples = @()
while ((Get-Date) -lt $end) {
  try {
    $health = try { (Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$Port/orb" -TimeoutSec 3).StatusCode } catch { 0 }
    $procs = Get-Process node,electron,powershell -ErrorAction SilentlyContinue
    $nodeElectron = $procs | Where-Object { $_.ProcessName -in @('node','electron') }
    $ws = ($nodeElectron | Measure-Object WorkingSet64 -Sum).Sum
    $cpu = ($nodeElectron | Measure-Object CPU -Sum).Sum
    $sample = [pscustomobject]@{
      at = (Get-Date).ToString("o")
      health = $health
      nodeElectronCount = @($nodeElectron).Count
      nodeElectronWsMiB = [math]::Round($ws / 1MB, 1)
      nodeElectronCpuSec = [math]::Round($cpu, 1)
      powershellHelpers = @($procs | Where-Object { $_.ProcessName -eq 'powershell' }).Count
    }
    $samples += $sample
    $sample | ConvertTo-Json -Compress | Add-Content -LiteralPath $Out
  } catch {}
  Start-Sleep -Seconds 5
}
$summary = [pscustomobject]@{
  samples = @($samples).Count
  minHealth = (@($samples | Select-Object -ExpandProperty health) | Measure-Object -Minimum).Minimum
  maxHealth = (@($samples | Select-Object -ExpandProperty health) | Measure-Object -Maximum).Maximum
  wsMiBMin = (@($samples | Select-Object -ExpandProperty nodeElectronWsMiB) | Measure-Object -Minimum).Minimum
  wsMiBMax = (@($samples | Select-Object -ExpandProperty nodeElectronWsMiB) | Measure-Object -Maximum).Maximum
  wsMiBAvg = [math]::Round((@($samples | Select-Object -ExpandProperty nodeElectronWsMiB) | Measure-Object -Average).Average, 1)
  helpersMax = (@($samples | Select-Object -ExpandProperty powershellHelpers) | Measure-Object -Maximum).Maximum
  started = if (@($samples).Count) { $samples[0].at } else { $null }
  ended = if (@($samples).Count) { $samples[-1].at } else { $null }
}
$summary | ConvertTo-Json -Compress | Add-Content -LiteralPath $Out
