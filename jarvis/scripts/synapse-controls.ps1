function Get-JarvisControl($root,$kind,$name) {
  $type=[Windows.Automation.ControlType]::$kind
  if(!$type){throw 'Invalid accessibility role.'}
  $condition=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,$type)
  $found=$null
  $items=$root.FindAll([Windows.Automation.TreeScope]::Descendants,$condition)
  foreach($item in $items){
    $current=$item.Current
    if($current.IsEnabled -and !$current.IsOffscreen -and !$current.IsPassword -and $current.Name.Trim() -eq $name){
      if($found){throw "Multiple visible controls named $name. Please narrow the target."}
      $found=$item
    }
  }
  return $found
}
function Invoke-JarvisControl($req) {
  $window=[IntPtr]::new([long]$req.hwnd)
  $root=[Windows.Automation.AutomationElement]::FromHandle($window)
  $kind=[string]$req.kind
  $name=[string]$req.name
  if($kind -eq 'Slider' -and $name -eq 'Brightness'){
    $instances=@(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -OperationTimeoutSec 2 | Where-Object Active)
    if($instances.Count -ne 1){throw 'No unique built-in display. Use the monitor brightness controls.'}
    $before=[int]$instances[0].CurrentBrightness
    $target=switch($req.change){
      'up' {[Math]::Min(100,$before+5)}
      'down' {[Math]::Max(1,$before-5)}
      'read' {$before}
      default {throw 'Use increase or decrease brightness.'}
    }
  }elseif($kind -notin 'Button','MenuItem','TabItem' -or $name -match '\b(send|purchase|pay|delete|clear|reset|discard|install|submit|publish|share|close|remove|erase all|save|print|sign out)\b'){
    throw 'Unsupported control.'
  }
  for($i=0;$i -lt 28;$i++){
    Assert-CurrentTurn $req
    $control=Get-JarvisControl $root $kind $name
    if($control){break}
    Start-Sleep -Milliseconds 95
  }
  if(!$control){throw "Couldn't identify $name. Check the app language and layout."}
  Assert-CurrentTurn $req
  if([JSynapseWin]::GetForegroundWindow() -ne $window){throw 'Focus changed before interaction. Retry with the window in front.'}
  if($kind -eq 'Slider'){
    if($target -ne $before){
      $range=$control.GetCurrentPattern([Windows.Automation.RangeValuePattern]::Pattern)
      if($range.Current.IsReadOnly -or $range.Current.Minimum -gt $target -or $range.Current.Maximum -lt $target){throw 'Brightness slider unavailable. Check display drivers.'}
      Assert-CurrentTurn $req
      $range.SetValue($target)
    }
    for($j=0;$j -lt 16;$j++){
      $after=Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -OperationTimeoutSec 2|Where-Object InstanceName -eq $instances[0].InstanceName
      if($after -and [int]$after.CurrentBrightness -eq $target){
        $status=if($before -eq $target){"Display brightness is $target%."}else{"Display brightness changed from $before% to $target%."}
        return @{ok=$true;status=$status}
      }
      Start-Sleep -Milliseconds 100
    }
    throw 'Brightness did not reach the requested level. Check adaptive brightness.'
  }
  if($kind -eq 'TabItem'){
    $selection=$control.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern)
    if(!$selection.Current.IsSelected){Assert-CurrentTurn $req; $selection.Select()}
  }elseif($kind -eq 'Button'){
    $toggle=$control.GetCurrentPattern([Windows.Automation.TogglePattern]::Pattern)
    if($toggle.Current.ToggleState.ToString() -ne 'On'){Assert-CurrentTurn $req; $toggle.Toggle()}
  }else{
    $menu=$control.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern)
    if($menu.Current.ExpandCollapseState.ToString() -ne 'Expanded'){Assert-CurrentTurn $req; $menu.Expand()}
  }
  for($i=0;$i -lt 12;$i++){
    if($selection -and $selection.Current.IsSelected){return @{ok=$true;status="$name tab selected."}}
    if($toggle -and $toggle.Current.ToggleState.ToString() -eq 'On'){return @{ok=$true;status="$name selected in Paint."}}
    if($menu -and $menu.Current.ExpandCollapseState.ToString() -eq 'Expanded'){return @{ok=$true;status="$name menu open."}}
    Start-Sleep -Milliseconds 70
  }
  throw "Could not verify $name."
}
