param([ValidateSet('tab','clipboard','media','context')][string]$Mode)
# Only read the address bar, player clock or explicitly requested clipboard.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
if ($Mode -eq 'clipboard') {
    @{ text = (Get-Clipboard -Raw -Format Text) } | ConvertTo-Json -Compress
    exit
}
function Get-MediaActivity {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $manager = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime]
    $extensions = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like "IAsyncOperation?1"
    } | Select-Object -First 1
    $async = $extensions.MakeGenericMethod($manager).Invoke($null,@($manager::RequestAsync()))
    if (!$async.Wait(1800)) { return }
    $session = $async.Result.GetCurrentSession()
    if (!$session) { return }
    $type = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType=WindowsRuntime]
    $info = $extensions.MakeGenericMethod($type).Invoke($null,@($session.TryGetMediaPropertiesAsync()))
    if (!$info.Wait(1800)) { return }
    $clock = $session.GetTimelineProperties()
    $seconds = $clock.Position.TotalSeconds
    if ($session.GetPlaybackInfo().PlaybackStatus.ToString() -eq 'Playing') {
        $delta = [DateTimeOffset]::Now.Subtract($clock.LastUpdatedTime).TotalSeconds
        if ($delta -ge 0 -and $delta -lt 7200) { $seconds += $delta }
    }
    return @{ title=$info.Result.Title; artist=$info.Result.Artist; seconds=[int]$seconds }
}
if ($Mode -eq 'media') {
    $media=Get-MediaActivity
    if (!$media) { $media=@{} }
    $media | ConvertTo-Json -Compress
    exit
}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$scope=[System.Windows.Automation.TreeScope]::Descendants
$ae=[System.Windows.Automation.AutomationElement]
$control=[System.Windows.Automation.ControlType]
$root=$ae::RootElement
$windows=$root.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition)
foreach ($window in $windows) {
    try {
        $proc=Get-Process -Id $window.Current.ProcessId -ErrorAction SilentlyContinue
        $title=$window.Current.Name
        if ($Mode -eq "context" -and $title -and !$window.Current.IsOffscreen) {
            if ($title -match 'InPrivate|Incognito|Private Browsing') { break }
            if ($proc.ProcessName -eq "explorer" -and $window.Current.ClassName -eq "CabinetWClass") {
                $shell=New-Object -ComObject Shell.Application
                $folder=$shell.Windows() | Where-Object { $_.HWND -eq $window.Current.NativeWindowHandle } | Select-Object -First 1
                $selected=$folder.Document.SelectedItems()
                if ($selected.Count -eq 1) {
                    @{file=$selected.Item(0).Path} | ConvertTo-Json -Compress
                    exit
                }
                break
            }
            if ($proc.ProcessName -in @('WINWORD','EXCEL','POWERPNT')) {
                $file=switch($proc.ProcessName){
                    WINWORD { [Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application').ActiveDocument.FullName }
                    EXCEL { [Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application').ActiveWorkbook.FullName }
                    POWERPNT { [Runtime.InteropServices.Marshal]::GetActiveObject('PowerPoint.Application').ActivePresentation.FullName }
                }
                if ($file){@{file=$file} | ConvertTo-Json -Compress;exit}
                break
            }
            if ($proc.ProcessName -notin @("chrome","msedge","brave","firefox","vivaldi") -and
                $title -match '^\*?([^\\/:*?"<>|]+\.(?:pdf|jpe?g|png|webp|gif|bmp|mp4|mov|mkv|webm|txt|docx?|xlsx?|pptx?))(?:\s+[-–—]|$)') {
                @{name=$Matches[1]} | ConvertTo-Json -Compress
                exit
            }
        }
        if ($proc.ProcessName -notin @("chrome","msedge","brave","firefox","vivaldi")) { continue }
        $title=$window.Current.Name
        if (!$title -or $title -match 'InPrivate|Incognito|Private Browsing|^JARVIS \|' -or $window.Current.IsOffscreen) { continue }
        $fields=$window.FindAll($scope,[System.Windows.Automation.PropertyCondition]::new($ae::ControlTypeProperty,$control::Edit))
        foreach ($field in $fields) {
            if ($field.Current.Name -notmatch '^(Address and search bar|Search or enter web address|Search with .* or enter address|Search or enter address|Address bar)$' -and $field.Current.AutomationId -ne "urlbar-input") { continue }
            $url=$field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
            if ($url -notmatch '^https?://' -and $url -match '^[a-z0-9.-]+\.[a-z]+(/|$)') { $url="https://$url" }
            if ($url -match '^file:///' -and $Mode -eq "context") {
                $data=@{file=([uri]$url).LocalPath}
            } elseif ($url -notmatch '^https?://' -or $url -match '^https?://(localhost|127\.0\.0\.1)(:|/)') { continue }
            else { $data=@{url=$url;title=$title} }
            if ($url -match '^https?://([a-z0-9-]+\.)?(youtube\.com|youtu\.be)/') {
                $sliders=$window.FindAll($scope,[System.Windows.Automation.PropertyCondition]::new($ae::ControlTypeProperty,$control::Slider))
                foreach($slider in $sliders) {
                    if ($slider.Current.Name -match 'seek|progress|position') {
                        try { $data.seconds=[int]$slider.GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern).Current.Value;break } catch {}
                    }
                }
                if (!$data.seconds) {
                    try {
                        $media=Get-MediaActivity
                        if ($media.title -and $title.Contains($media.title)) { $data.seconds=$media.seconds }
                    } catch {}
                }
            }
            if ($url -match '\.pdf([?#]|$)') {
                foreach($f in $fields) {
                    if($f.Current.Name -match '^Page( number)?$') {
                        try { $data.page=[int]$f.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value } catch {}
                    }
                }
            }
            $data | ConvertTo-Json -Compress
            exit
        }
    } catch { continue }
}
Write-Output '{}'
