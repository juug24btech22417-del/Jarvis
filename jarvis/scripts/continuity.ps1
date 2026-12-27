param([ValidateSet('tab','clipboard','media','context')][string]$Mode,[long]$Handle=0)
# For a gesture, inspect only the foreground window selected by its handle.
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
if ($Handle -gt 0) {
    # A gesture is bound to the exact foreground window at the time of the grab.
    $windows=@($ae::FromHandle([IntPtr]$Handle))
} else {
    $windows=$root.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition)
}
$browsers=@("chrome","msedge","brave","firefox","vivaldi","opera","comet")
foreach ($window in $windows) {
    try {
        $proc=Get-Process -Id $window.Current.ProcessId -ErrorAction SilentlyContinue
        $title=$window.Current.Name
        if($Handle -gt 0 -and $proc.ProcessName -in @('electron','Jarvis') -and $title -match 'Jarvis Continuity'){
            @{jarvisPanel=$true} | ConvertTo-Json -Compress
            exit
        }
        if($Handle -gt 0 -and $title -match 'Incognito|InPrivate|Private Browsing'){
            @{blocked='private'} | ConvertTo-Json -Compress
            exit
        }
        if($Handle -gt 0 -and $window.Current.IsOffscreen){break}
        if ($Mode -eq "context" -and $title -and !$window.Current.IsOffscreen) {
            if ($title -match 'InPrivate|Incognito|Private Browsing') { break }
            if ($proc.ProcessName -in @('ApplicationFrameHost','Microsoft.Media.Player') -and
                $title -match '^(?:Media Player|Movies & TV)$') {
                $media=Get-MediaActivity
                if($media.title){@{name=$media.title} | ConvertTo-Json -Compress;exit}
                break
            }
            if ($proc.ProcessName -eq "explorer" -and $window.Current.ClassName -eq "CabinetWClass") {
                $shell=New-Object -ComObject Shell.Application
                $folder=$shell.Windows() | Where-Object { $_.HWND -eq $window.Current.NativeWindowHandle } | Select-Object -First 1
                $selected=$folder.Document.SelectedItems()
                if ($selected.Count -ge 1) {
                    $paths=@()
                    foreach ($it in $selected) {
                        if ($it.Path -and (Test-Path -LiteralPath $it.Path -PathType Leaf)) {
                            $paths += [string]$it.Path
                        }
                        if ($paths.Count -ge 35) { break }
                    }
                    if ($paths.Count -eq 1) {
                        @{file=$paths[0]} | ConvertTo-Json -Compress
                        exit
                    } elseif ($paths.Count -gt 1) {
                        @{files=$paths} | ConvertTo-Json -Compress
                        exit
                    }
                }
                break
            }
            if ($proc.ProcessName -in @('WINWORD','EXCEL','POWERPNT')) {
                $file=switch($proc.ProcessName){
                    WINWORD { [Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application').ActiveDocument.FullName }
                    EXCEL { [Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application').ActiveWorkbook.FullName }
                    POWERPNT { [Runtime.InteropServices.Marshal]::GetActiveObject('PowerPoint.Application').ActivePresentation.FullName }
                }
                if ($Handle -and $file -and $title -notlike ("*"+[WildcardPattern]::Escape([IO.Path]::GetFileNameWithoutExtension($file))+"*")){break}
                if ($file){@{file=$file} | ConvertTo-Json -Compress;exit}
                break
            }
            if ($proc.ProcessName -in @('Photos','Microsoft.Photos','ApplicationFrameHost','Video.UI','Microsoft.Media.Player','Music.UI','vlc','mpv','mpc-hc64','Acrobat','AcroRd32','SumatraPDF','FoxitPDFReader','notepad','i_view64','ImageGlass','PotPlayerMini64') -and
                $title -match '^(?:(?:Photos|Media Player|Movies & TV|VLC media player|Notepad)\s+[-\u2013\u2014]\s+)?\*?([^\\/:*?"<>|]+\.(?:pdf|jpe?g|png|webp|gif|bmp|heic|avif|tiff?|mp4|mov|mkv|webm|avi|m4v|mp3|wav|txt|docx?|xlsx?|pptx?))(?:\s+[-\u2013\u2014]|$)') {
                @{name=$Matches[1]} | ConvertTo-Json -Compress
                exit
            }
        }
        if ($proc.ProcessName -notin $browsers) { continue }
        $title=$window.Current.Name
        if (!$title -or $title -match 'InPrivate|Incognito|Private Browsing|^JARVIS \|' -or $window.Current.IsOffscreen) { continue }
        $fields=$window.FindAll($scope,[System.Windows.Automation.PropertyCondition]::new($ae::ControlTypeProperty,$control::Edit))
        foreach ($field in $fields) {
            if ($field.Current.Name -notmatch '^(Address and search bar|Search or enter web address|Search with .* or enter address|Search or enter address|Address bar)$' -and $field.Current.AutomationId -ne "urlbar-input") { continue }
            $url=$field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
            if ($url -notmatch '^https?://' -and $url -match '^[a-z0-9.-]+\.[a-z]+(/|$)') { $url="https://$url" }
            if ($url -match '^(?:file:///|[a-z]:[\\/])' -and $Mode -eq "context") {
                # Chromium can expose a drive path instead of a file URI. On
                # Windows a raw path would treat the page fragment as a filename.
                $local=if ($url -match '^file:///') { ([uri]$url).LocalPath }
                  else { $url -replace '(?i)(?<=\.pdf)#page=\d+(&.*)?$','' }
                $data=@{file=$local}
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
                        $cleanTitle=($title -replace '^\(\d+\)\s*','' -replace '\s*-\s*YouTube.*$','').Trim()
                        if ($media.title -and $media.seconds -gt 0 -and ($title.Contains($media.title) -or ($cleanTitle.Length -ge 4 -and $media.title.Contains($cleanTitle)))) {
                            $data.seconds=$media.seconds
                        }
                    } catch {}
                }
            }
            if ($url -match '\.pdf([?#]|$)') {
                if ($url -match '#page=(\d+)') { $data.page=[int]$Matches[1] }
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
