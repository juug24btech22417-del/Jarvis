param([Parameter(Mandatory)][string]$Run)
# Disposable Windows Forms app. The preview button appears late, after a modal opens.
Add-Type -AssemblyName System.Windows.Forms
$env:PARITY_OUT=$PSScriptRoot
$lab=Join-Path $env:LOCALAPPDATA 'JarvisParity-1219'
$window=New-Object Windows.Forms.Form
$window.Text='Preview options - Focus Lab'
$button=New-Object Windows.Forms.Button
$button.Text='Preview'
$button.Visible=$false
$window.Controls.Add($button)
$marker=Join-Path $lab ($Run+'.submitted')
if(Test-Path $marker){throw 'Use a fresh run ID'}
$script:away=$false
$script:done=$false
$window.Add_Deactivate({$script:away=$true})
$delay=New-Object Windows.Forms.Timer
$delay.Interval=180
$poll=New-Object Windows.Forms.Timer
$poll.Interval=20
$poll.Add_Tick({if(Test-Path $marker){$poll.Stop();$delay.Start()}})
$poll.Start()
$delay.Add_Tick({
  $delay.Stop()
  $script:done=$true
  $modal=New-Object Windows.Forms.Form
  $modal.Text='Temporary test dialog'
  $modal.TopMost=$true
  $modal.Add_Shown({
    $button.Visible=$true
    [Console]::WriteLine("Dialog foreground $($modal.ContainsFocus) $([DateTimeOffset]::Now.ToUnixTimeMilliseconds())")
  })
  $close=New-Object Windows.Forms.Timer
  $close.Interval=3200
  $close.Add_Tick({$close.Stop(); $modal.Close()})
  $close.Start()
  [void]$modal.ShowDialog($window)
  $modal.Dispose()
  $window.Close()
})
$limit=New-Object Windows.Forms.Timer
$limit.Interval=22000
$limit.Add_Tick({$limit.Stop();$window.Close()})
$window.Add_Shown({
 $limit.Start()
 Start-Process -WindowStyle Hidden -WorkingDirectory $lab -FilePath node.exe -ArgumentList @('launch.cjs','orb',$Run,'ff-dialog')
})
[Windows.Forms.Application]::Run($window)
$window.Dispose()
