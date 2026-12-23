function Assert-CurrentTurn($req) {
  $file=Join-Path $env:TEMP 'jarvis-synapse-stop.flag'
  if([IO.File]::Exists($file)){throw 'Interrupted'}
  $epoch=if([IO.File]::Exists("$file.epoch")){[IO.File]::ReadAllText("$file.epoch")}else{''}
  if($epoch -ne $req.epoch -or [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -gt [long]$req.deadline){throw 'Turn expired'}
}
function Find-CalcControl($root,$id) {
  $condition=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::AutomationIdProperty,$id)
  $root.FindFirst([Windows.Automation.TreeScope]::Descendants,$condition)
}
function Invoke-JarvisCalculation($req) {
  $expr=[string]$req.expression
  if($expr -notmatch '^[0-9]+(?:\.[0-9]+)?[+*/-][0-9]+(?:\.[0-9]+)?$'){throw 'Use one two-number calculation in Calculator.'}
  $hwnd=[IntPtr]::new([long]$req.hwnd)
  $display=$null
  # A suspended/background UWP Calculator can expose its window before its
  # accessibility tree is ready. Observe adaptively for a bounded time.
  for($i=0;$i -lt 18 -and !$display;$i++){
    $root=[Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $display=Find-CalcControl $root 'CalculatorResults'
    if(!$display -or !$display.Current.Name){$display=$null; Start-Sleep -Milliseconds 90}
  }
  if(!$display){throw 'Switch Calculator to Standard mode.'}
  $ids=@{'*'='multiplyButton';'+'='plusButton';'-'='minusButton';'/'='divideButton';'.'='decimalSeparatorButton'}
  $keys=@('clearButton')
  foreach($ch in $expr.ToCharArray()){
    $c=[string]$ch
    if($ids.ContainsKey($c)){$keys+=$ids[$c]}else{$keys+=('num'+$c+'Button')}
  }
  $keys+='equalButton'
  $map=@{}
  foreach($id in ($keys|Select-Object -Unique)){
    $button=$null
    for($k=0;$k -lt 12 -and !$button;$k++){
      $root=[Windows.Automation.AutomationElement]::FromHandle($hwnd)
      $button=Find-CalcControl $root $id
      if(!$button -and $id -eq 'clearButton'){$button=Find-CalcControl $root 'clearEntryButton'}
      if(!$button){Start-Sleep -Milliseconds 80}
    }
    if(!$button){throw 'Calculator layout changed. Use Standard mode.'}
    $map[$id]=$button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
  }
  foreach($id in $keys){
    Assert-CurrentTurn $req
    if([JSynapseWin]::GetForegroundWindow() -ne $hwnd){throw 'Calculator lost focus. Retry in Calculator.'}
    $map[$id].Invoke()
  }
  for($i=0;$i -lt 30;$i++){
    $s=($display.Current.Name -replace '[^0-9.,-]','') -replace ',',''
    if($s -and [Math]::Abs([double]$s - [double]$req.expected) -lt 0.00000001){
      return @{ok=$true;value=$s;source='CalculatorResults'}
    }
    Start-Sleep -Milliseconds 50
  }
  throw 'Calculator display did not match the expected value.'
}
function Invoke-JarvisMedia($req){
  [void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control,ContentType=WindowsRuntime]
  $mgr=AwaitWinRt ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  $sessions=@($mgr.GetSessions()|Where-Object{
    $id=$_.SourceAppUserModelId
    !$req.target -or ($req.target -eq 'spotify' -and $id -match 'spotify') -or ($req.target -eq 'music' -and $id -match 'spotify|zunemusic|music')
  })
  if($req.target -eq 'youtube' -or $req.target -eq 'video'){throw 'No verified video tab. Open a video through Jarvis first.'}
  if(!$sessions.Count){throw 'No matching Windows media session. Start playback in that app first.'}
  if($sessions.Count -ne 1){throw 'Multiple media sessions. Which app should I control?'}
  $s=$sessions[0]
  $action=$req.command
  $goal=if($action -eq 'pause'){'Paused'}elseif($action -eq 'play'){'Playing'}else{''}
  if($goal -and $s.GetPlaybackInfo().PlaybackStatus.ToString() -eq $goal){return @{ok=$true;status=$goal;changed=$false}}
  $properties=[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]
  $old=AwaitWinRt ($s.TryGetMediaPropertiesAsync()) $properties
  if(!$goal -and !$old.Title){throw 'Track identity unavailable.'}
  Assert-CurrentTurn $req
  $op=switch($action){
    'pause' {$s.TryPauseAsync()}
    'play' {$s.TryPlayAsync()}
    'next' {$s.TrySkipNextAsync()}
    'previous' {$s.TrySkipPreviousAsync()}
    default {throw 'Unsupported media control.'}
  }
  if(!(AwaitWinRt $op ([bool]))){throw 'This session rejected playback control.'}
  for($i=0;$i -lt 12;$i++){
    Start-Sleep -Milliseconds 120
    if($goal -and $s.GetPlaybackInfo().PlaybackStatus.ToString() -eq $goal){return @{ok=$true;status=$goal;changed=$true}}
    if(!$goal){
      $new=AwaitWinRt ($s.TryGetMediaPropertiesAsync()) $properties
      if($new.Title -and $new.Title -ne $old.Title){return @{ok=$true;status='Track changed';changed=$true}}
    }
  }
  throw 'The player did not confirm the requested change. Check playback before retrying.'
}
