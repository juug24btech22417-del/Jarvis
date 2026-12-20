param([switch]$Interrupt,[string]$Run)
# Observe only window geometry. Move the test browser and restore it afterward.
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class InspectGuide {
 public delegate bool Visit(IntPtr w,IntPtr p);
 [DllImport("user32.dll")] static extern bool EnumWindows(Visit cb,IntPtr p);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
 [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr w,out int pid);
 [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr w);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr w);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr w,int m);
 [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr w,IntPtr z,int x,int y,int a,int b,int flags);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr w,out R r);
 public struct R {public int x,y,r,b;}
 public static R Bounds(IntPtr w){R r;GetWindowRect(w,out r);return r;}
 public static IntPtr Ring(int[] ids){
   IntPtr found=IntPtr.Zero;
   EnumWindows((w,p)=>{int id;GetWindowThreadProcessId(w,out id);
     if(Array.IndexOf(ids,id)>=0&&IsWindowVisible(w)){R r=Bounds(w);if(r.r-r.x>=24&&r.r-r.x<250&&r.b-r.y>=24&&r.b-r.y<200){found=w;return false;}}
     return true;
   },IntPtr.Zero);return found;
 }
}
"@
[void][InspectGuide]::SetProcessDPIAware()
$comet=(Get-Process comet|Where-Object MainWindowHandle -NE 0|Select-Object -First 1).MainWindowHandle
$chrome=(Get-Process chrome|Where-Object {$_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -notmatch 'Chrome for Testing'}|Select-Object -First 1).MainWindowHandle
if(!$comet -or !$chrome){throw 'Open both browsers first'}
Add-Type -AssemblyName System.Windows.Forms
function Show-Interruption {
  if([InspectGuide]::GetForegroundWindow() -ne $comet){throw 'Lost foreground before test'}
  [void][InspectGuide]::ShowWindow($comet,6)
  try{
    Start-Sleep -Milliseconds 370
    Write-Output "Foreground changed $([InspectGuide]::GetForegroundWindow() -ne $comet) $([DateTimeOffset]::Now.ToUnixTimeMilliseconds())"
    if($ring){Write-Output "Ring gone $([InspectGuide]::Ring($ids) -eq [IntPtr]::Zero)"}
  }finally{[void][InspectGuide]::ShowWindow($comet,9)}
}
$limit=(Get-Date).AddSeconds(24)
$prev=[InspectGuide]::GetForegroundWindow()
Write-Output 'Observer armed'
if($Run){
 $lab=Join-Path $env:LOCALAPPDATA 'JarvisParity-1219'
 $env:PARITY_OUT=$PSScriptRoot
 $suite=if($Interrupt){'ff-focus'}else{'ff-pointer'}
 Start-Process -WindowStyle Hidden -WorkingDirectory $lab -FilePath node.exe -ArgumentList @('launch.cjs','orb',$Run,$suite)
}
while((Get-Date) -lt $limit){
 $fg=[InspectGuide]::GetForegroundWindow()
 if($Interrupt){
   if($fg -eq $comet -and $prev -ne $comet){
     Show-Interruption
     return
   }
   $prev=$fg
 }else{
   $ids=@(Get-Process powershell|Where-Object Id -NE $PID|Select-Object -ExpandProperty Id)
   $ring=[InspectGuide]::Ring($ids)
   if($fg -eq $comet -and $ring -ne [IntPtr]::Zero){
     Start-Sleep -Milliseconds 270
     $before=[InspectGuide]::Bounds($ring)
     if(!$before.x -and !$before.y){continue}
     $max=[InspectGuide]::IsZoomed($comet)
     if($max){[void][InspectGuide]::ShowWindow($comet,9)}
     $pos=[InspectGuide]::Bounds($comet)
     try{
       [void][InspectGuide]::SetWindowPos($comet,[IntPtr]::Zero,81,114,0,0,21)
       Start-Sleep -Milliseconds 520
       $after=[InspectGuide]::Bounds($ring)
       Write-Output "Ring XY $($before.x),$($before.y) to $($after.x),$($after.y) size $($after.r-$after.x)x$($after.b-$after.y)"
       & "$PSScriptRoot/browser-observe.ps1"
       Show-Interruption
     }finally{
       [void][InspectGuide]::SetWindowPos($comet,[IntPtr]::Zero,$pos.x,$pos.y,0,0,21)
       if($max){[void][InspectGuide]::ShowWindow($comet,3)}
     }
     return
   }
 }
 Start-Sleep -Milliseconds 30
}
Write-Output 'Observer timed out'
