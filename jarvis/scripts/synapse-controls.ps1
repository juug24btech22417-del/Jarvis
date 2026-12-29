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
function Get-JarvisControlFingerprint($root) {
  $out=New-Object System.Collections.ArrayList
  try{
    $all=$root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
    foreach($el in $all){
      try{
        $c=$el.Current
        if(-not $c.IsOffscreen -and $c.Name){[void]$out.Add($c.ControlType.ProgrammaticName+':'+$c.Name)}
      }catch{}
    }
  }catch{}
  return ($out -join '|')
}
function Invoke-JarvisScroll($req) {
  $window=[IntPtr]::new([long]$req.hwnd)
  $root=[Windows.Automation.AutomationElement]::FromHandle($window)
  if(!$root){throw 'No accessible window.'}
  if([JSynapseWin]::GetForegroundWindow() -ne $window){throw 'Focus changed before scrolling. Bring the window forward and retry.'}
  $direction=[string]$req.direction
  if($direction -notin 'up','down','left','right'){throw 'Unsupported scroll direction.'}
  $vertical=($direction -eq 'up' -or $direction -eq 'down')
  $items=$root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
  $chosen=$null;$pattern=$null;$best=-1
  foreach($item in $items){
    try{
      $c=$item.Current
      if($c.IsOffscreen -or $c.IsPassword){continue}
      $sp=$null
      if(!$item.TryGetCurrentPattern([Windows.Automation.ScrollPattern]::Pattern,[ref]$sp)){continue}
      $cur=$sp.Current
      if($vertical -and !$cur.VerticallyScrollable){continue}
      if(!$vertical -and !$cur.HorizontallyScrollable){continue}
      $r=$c.BoundingRectangle
      $area=[long]([math]::Max(1,$r.Width)*[math]::Max(1,$r.Height))
      if($area -gt $best){$best=$area;$chosen=$item;$pattern=$sp}
    }catch{}
  }
  if(!$chosen){throw 'No accessible scroll area in this window.'}
  $beforeV=[double]$pattern.Current.VerticalScrollPercent
  $beforeH=[double]$pattern.Current.HorizontalScrollPercent
  $step=if([int]$req.amount -le 1){[Windows.Automation.ScrollAmount]::SmallIncrement}else{[Windows.Automation.ScrollAmount]::LargeIncrement}
  $amount=if($direction -eq 'down' -or $direction -eq 'right'){$step}else{[Windows.Automation.ScrollAmount]::LargeDecrement}
  Assert-CurrentTurn $req
  if($vertical){$pattern.Scroll([Windows.Automation.ScrollAmount]::NoAmount,$amount)}
  else{$pattern.Scroll($amount,[Windows.Automation.ScrollAmount]::NoAmount)}
  for($i=0;$i -lt 14;$i++){
    Start-Sleep -Milliseconds 90
    try{
      $afterV=[double]$pattern.Current.VerticalScrollPercent
      $afterH=[double]$pattern.Current.HorizontalScrollPercent
      if([math]::Abs($afterV-$beforeV) -gt 0.01 -or [math]::Abs($afterH-$beforeH) -gt 0.01){
        return @{ok=$true;status="Scrolled $direction."}
      }
    }catch{}
  }
  throw 'The scroll area did not move. It may already be at the edge.'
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
  }elseif($kind -eq 'Edit'){
    if($null -eq $req.value -or $name -match '\b(password|passcode|secret|token|credential|pin)\b'){throw 'Unsupported control.'}
  }elseif($kind -notin 'Button','MenuItem','TabItem','ListItem','TreeItem','DataItem','CheckBox','RadioButton' -or $name -match '\b(send|purchase|pay|delete|clear|reset|discard|install|uninstall|submit|publish|share|close|remove|erase all|save|print|sign out|shutdown|restart|format)\b'){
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
  $selection=$null;$toggle=$null;$menu=$null;$invoke=$null;$before=''
  $desired=$null
  if($req.state){$desired=[string]$req.state;if($desired -notin 'On','Off'){throw 'Unsupported desired state.'}}
  if($kind -eq 'Edit'){
    $text=[string]$req.value
    if($text.Length -gt 240 -or $text -match '[\r\n\x00-\x1f]'){throw 'Unsupported text value.'}
    $value=$null
    if(-not $control.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$value)){throw "$name does not support accessible typing."}
    $existing=[string]$value.Current.Value
    if($existing.Length -gt 0 -and $existing -cne $text){throw "$name already has text. Clear it yourself or choose an empty field."}
    if($existing -cne $text){Assert-CurrentTurn $req; $value.SetValue($text)}
    for($j=0;$j -lt 16;$j++){
      if([string]$value.Current.Value -ceq $text){return @{ok=$true;status="Typed into $name.";value=$text}}
      Start-Sleep -Milliseconds 80
    }
    throw "Could not verify the text in $name."
  }
  if($kind -in 'TreeItem','DataItem'){
    # Tree and list items can expand, be selected, or be invoked. Try each
    # accessible pattern in that order and verify the real state change.
    $expand=$null
    if($control.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern,[ref]$expand)){
      if($expand.Current.ExpandCollapseState.ToString() -ne 'Expanded'){Assert-CurrentTurn $req; $expand.Expand()}
      for($i=0;$i -lt 20;$i++){
        if($expand.Current.ExpandCollapseState.ToString() -eq 'Expanded'){
          return @{ok=$true;status="$name expanded.";expanded=$true;selected=$false}
        }
        Start-Sleep -Milliseconds 90
      }
    }
    $selection=$null
    if($control.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern,[ref]$selection)){
      if(!$selection.Current.IsSelected){Assert-CurrentTurn $req; $selection.Select()}
      for($i=0;$i -lt 16;$i++){
        if($selection.Current.IsSelected){return @{ok=$true;status="$name selected.";selected=$true;expanded=$false}}
        Start-Sleep -Milliseconds 75
      }
    }
    $invoke=$null
    if($control.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)){
      $before=Get-JarvisControlFingerprint $root
      Assert-CurrentTurn $req; $invoke.Invoke()
      for($i=0;$i -lt 18;$i++){
        Start-Sleep -Milliseconds 90
        if((Get-JarvisControlFingerprint $root) -ne $before){return @{ok=$true;status="$name activated.";expanded=$false;selected=$false}}
      }
    }
    throw "Could not verify $name."
  }
  if($kind -in 'TabItem','ListItem','RadioButton'){
    $selection=$control.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern)
    if(!$selection.Current.IsSelected){Assert-CurrentTurn $req; $selection.Select()}
    for($i=0;$i -lt 14;$i++){
      if($selection.Current.IsSelected){
        $status=if($kind -eq 'TabItem'){"$name tab selected."}else{"$name selected."}
        return @{ok=$true;status=$status;selected=$true}
      }
      Start-Sleep -Milliseconds 70
    }
    throw "Could not verify $name."
  }
  if($kind -in 'Button','CheckBox'){
    if($control.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern,[ref]$toggle)){
      $want=if($desired){$desired}else{'On'}
      if($toggle.Current.ToggleState.ToString() -ne $want){Assert-CurrentTurn $req; $toggle.Toggle()}
      for($i=0;$i -lt 16;$i++){
        if($toggle.Current.ToggleState.ToString() -eq $want){
          $status=if($want -eq 'On'){"$name turned on."}else{"$name turned off."}
          return @{ok=$true;status=$status;state=$want}
        }
        Start-Sleep -Milliseconds 70
      }
      throw "Could not verify $name."
    }
    if($kind -eq 'CheckBox'){throw "$name cannot be toggled by accessibility."}
    if($control.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern,[ref]$menu)){
      if($menu.Current.ExpandCollapseState.ToString() -ne 'Expanded'){Assert-CurrentTurn $req; $menu.Expand()}
    }elseif($control.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)){
      # Disclosure buttons such as navigation toggles often expose only Invoke.
      # Verify the outcome by requiring the visible control tree to change.
      $before=Get-JarvisControlFingerprint $root
      Assert-CurrentTurn $req
      $invoke.Invoke()
    }else{throw "$name cannot be activated by accessibility."}
  }else{
    $menu=$control.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern)
    if($menu.Current.ExpandCollapseState.ToString() -ne 'Expanded'){Assert-CurrentTurn $req; $menu.Expand()}
  }
  for($i=0;$i -lt 30;$i++){
    if($menu -and $menu.Current.ExpandCollapseState.ToString() -eq 'Expanded'){return @{ok=$true;status="$name menu open.";expanded=$true}}
    if($invoke -and (Get-JarvisControlFingerprint $root) -ne $before){return @{ok=$true;status="$name activated."}}
    Start-Sleep -Milliseconds 100
  }
  throw "Could not verify $name."
}
