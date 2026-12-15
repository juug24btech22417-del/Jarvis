@echo off
setlocal
echo Jarvis - Windows camera recovery
echo.
echo This restarts Windows Camera Frame Server and its monitor.
echo Close any video calls and other camera apps first.
echo This will not change camera permissions, settings, or your pairing.
choice /C YN /M "Restart camera services now"
if errorlevel 2 exit /b 0
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "try { $p = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile -NonInteractive -Command $ErrorActionPreference=''Stop''; $camera=Get-Service FrameServer; $monitor=Get-Service FrameServerMonitor; foreach($s in @($camera,$monitor)){if($s.Status -eq ''Running''){$s.Stop()}; $s.WaitForStatus(''Stopped'',[TimeSpan]::FromSeconds(12))}; Start-Service FrameServerMonitor; Start-Service FrameServer'; exit $p.ExitCode } catch { exit 1 }"
if errorlevel 1 (
  echo Recovery did not finish. If you approved the Windows prompt, restart Windows.
) else (
  echo Return to Air Handoff and press Retry. Refresh the page if necessary.
)
pause
