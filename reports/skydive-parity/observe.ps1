param([string]$Mode)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$obs=@{}
if ($Mode -eq 'settings'){
 $obs.level=(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -OperationTimeoutSec 2|Where-Object Active).CurrentBrightness
}
$cond=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,(@{settings='Settings';calculator='Calculator'}[$Mode]+''))
$root=if($Mode -in 'settings','calculator'){
 [Windows.Automation.AutomationElement]::RootElement.FindFirst([Windows.Automation.TreeScope]::Children,$cond)
}else{
 $p=Get-Process $Mode |Where-Object MainWindowHandle|Select-Object -First 1
 [Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
}
if($root){
 if($Mode -eq 'settings'){
   $cond=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,'SystemSettings_Display_Multimon_Brightness_Slider')
   $slider=$root.FindFirst([Windows.Automation.TreeScope]::Descendants,$cond)
   $obs.display=$slider -and !$slider.Current.IsOffscreen
   $obs|ConvertTo-Json -Compress
   exit
 }
 $els=$root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
 foreach($el in $els){
   $a=$el.Current
   if($a.AutomationId -eq 'SystemSettings_Display_Multimon_Brightness_Slider'){$obs.display=!$a.IsOffscreen}
   if($a.AutomationId -eq 'CalculatorResults'){$obs.readout=$a.Name}
   if($a.Name -in 'Pencil','Eraser','Line','Rectangle' -and $a.ControlType.ProgrammaticName -eq 'ControlType.Button'){
    $obs[$a.Name]=$el.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern).Current.ToggleState.ToString()
   }
   if($a.Name -in 'Edit','View','File' -and $a.ControlType.ProgrammaticName -eq 'ControlType.MenuItem'){
    $obs[$a.Name]=$el.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern).Current.ExpandCollapseState.ToString()
   }
 }
}
$obs|ConvertTo-Json -Compress
