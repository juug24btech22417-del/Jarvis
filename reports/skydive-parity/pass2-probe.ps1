$ErrorActionPreference = "SilentlyContinue"
try {
  $r = Invoke-WebRequest -Uri http://127.0.0.1:3000/api/health -TimeoutSec 5 -UseBasicParsing
  "PORT3000_STATUS:" + $r.StatusCode
} catch {
  "PORT3000_ERR:" + $_.Exception.Message
}
try {
  $listeners = Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in 3000,3078,3199,3391 }
  "LISTENERS:"
  $listeners | ForEach-Object { "port=" + $_.LocalPort + " pid=" + $_.OwningProcess }
} catch { "LISTENERS_ERR:" + $_.Exception.Message }
"PROCESSES:"
Get-CimInstance Win32_Process | Where-Object { $_.Name -in "node.exe","python.exe","powershell.exe","electron.exe","msedge.exe" } | ForEach-Object {
  "name=" + $_.Name + " pid=" + $_.ProcessId + " wsMB=" + [math]::Round($_.WorkingSetSize/1MB,1) + " cpuSec=" + [math]::Round(($_.KernelModeTime + $_.UserModeTime)/10000000,1) + " cmd=" + ($_.CommandLine -replace "\s+"," ").Substring(0,[Math]::Min(160,($_.CommandLine -replace "\s+"," ").Length))
}
