param([string]$OutputFile)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class InspectCanvas {
 [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
[void][InspectCanvas]::SetProcessDPIAware()
$proc=Get-Process mspaint|Where-Object {$_.MainWindowHandle -eq [InspectCanvas]::GetForegroundWindow() -and $_.MainWindowTitle -match 'Untitled - Paint'}
if(!$proc){throw 'Paint is not in front'}
$root=[Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
$cond=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,'image')
$canvas=$root.FindFirst([Windows.Automation.TreeScope]::Descendants,$cond)
if($canvas.Current.Name -notmatch 'Pencil.*Canvas'){throw 'Unexpected tool'}
$b=$canvas.Current.BoundingRectangle
$s=[int][math]::Min(460.0,[math]::Min($b.Width,$b.Height)-44)
$width=[int]$b.Width-32
$bmp=[Drawing.Bitmap]::new($width,$s)
$draw=[Drawing.Graphics]::FromImage($bmp)
try{
 $draw.CopyFromScreen([int]($b.X+16),[int]($b.Y+($b.Height-$s)/2),0,0,$bmp.Size)
 if([InspectCanvas]::GetForegroundWindow() -eq $proc.MainWindowHandle){$bmp.Save($OutputFile,[Drawing.Imaging.ImageFormat]::Png)}
}finally{$draw.Dispose();$bmp.Dispose()}
