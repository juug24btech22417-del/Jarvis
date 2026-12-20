Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$cond=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Button)
foreach($p in (Get-Process chrome,comet -ErrorAction SilentlyContinue|Where-Object {$_.MainWindowHandle -ne 0})){
  $root=[Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
  foreach($b in $root.FindAll([Windows.Automation.TreeScope]::Descendants,$cond)){
    $v=$b.Current
    if($v.Name -match '^(New tab|Back|Home)$' -and !$v.IsOffscreen){
      $rect=$v.BoundingRectangle
      Write-Output "$($p.Name) $($v.Name) $($v.IsEnabled) $([int]($rect.X+$rect.Width/2)) $([int]($rect.Y+$rect.Height/2))"
    }
  }
}
