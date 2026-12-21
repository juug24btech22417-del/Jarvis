# Drive only the Spotify search results. Never click a screen coordinate or
# type into the foreground app, which can change while the phone is in use.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$query = $env:JARVIS_TRACK_QUERY
if ([string]::IsNullOrWhiteSpace($query)) { throw 'Missing song title' }
$scope = [System.Windows.Automation.TreeScope]::Descendants
$all = [System.Windows.Automation.Condition]::TrueCondition
function Get-TrackWords([string]$value) {
    return (($value.ToLowerInvariant() -replace '[^\p{L}\p{N}]+',' ').Trim())
}
function Get-SpotifyWindow {
    Get-Process Spotify -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
}
# Spotify often corrects a single transcription error in its top hit.
# Limit approximate matching to that hit and to sufficiently long titles.
function Test-CloseTitle([string]$title, [string]$queryWords) {
    $a = $title -replace ' ', ''
    $b = $queryWords -replace ' ', ''
    $n = $a.Length
    $m = $b.Length
    $tolerance = [Math]::Min(2, [Math]::Floor([Math]::Min($n, $m) / 6))
    if (!$tolerance -or [Math]::Abs($n - $m) -gt $tolerance) { return $false }
    $prev = 0..$m
    for ($i = 1; $i -le $n; $i++) {
        $curr = [int[]]::new($m + 1)
        $curr[0] = $i
        for ($j = 1; $j -le $m; $j++) {
            $sub = $prev[$j-1] + [int]($a[$i-1] -ne $b[$j-1])
            $curr[$j] = [Math]::Min($sub, 1 + [Math]::Min($curr[$j-1], $prev[$j]))
        }
        $prev = $curr
    }
    return $prev[$m] -le $tolerance
}
function Find-Track([string]$words) {
    $win = Get-SpotifyWindow
    if (!$win) { return }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($win.MainWindowHandle)
    $condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, 'Search results')
    $results = $root.FindFirst($scope, $condition)
    if (!$results) { return }
    $rows = $results.FindAll([System.Windows.Automation.TreeScope]::Children, $all)
    $best = $null
    for ($i = 0; $i -lt $rows.Count; $i++) {
        $row = $rows[$i]
        $title = $row.Current.Name
        if (!$title) { continue }
        $key = Get-TrackWords $title
        if (!$key) { continue }
        $exact = $key -eq $words
        if (!$exact -and !(" $key ".Contains(" $words ") -or " $words ".Contains(" $key ")) -and
            !($i -eq 0 -and (Test-CloseTitle $key $words))) { continue }
        $song = $false
        $button = $null
        foreach ($child in $row.FindAll($scope, $all)) {
            $name = $child.Current.Name
            if ($name -match '^Song\b') { $song = $true }
            if ($child.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $name -match '^(Play|Pause)( |$)') {
                $button = $child
            }
        }
        if (!$song -or !$button) { continue }
        $candidate = @{ title=$title; button=$button }
        if ($exact) { return $candidate }
        if (!$best) { $best = $candidate }
    }
    return $best
}
function Get-VerifiedPlayback([string]$title) {
    $window = Get-SpotifyWindow
    $playing = $window.MainWindowTitle
    if (!$playing -or !(Get-TrackWords $playing).Contains((Get-TrackWords $title))) { return }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($window.MainWindowHandle)
    $condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, 'Pause')
    if ($root.FindFirst($scope, $condition)) { return $playing }
}
# Spotify for Windows decodes the protocol argument and then the search
# path. A single escape turns a space into a literal "+" in the search box.
$uri = 'spotify:search:' + [uri]::EscapeDataString([uri]::EscapeDataString($query))
Start-Process -FilePath $uri -WindowStyle Hidden
$limit = [DateTime]::UtcNow.AddSeconds(17)
if ($env:JARVIS_SEARCH_ONLY -eq '1') {
    $edit = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Edit)
    while ([DateTime]::UtcNow -lt $limit) {
        Start-Sleep -Milliseconds 220
        $win=Get-SpotifyWindow
        if (!$win) { continue }
        try {
            $root=[System.Windows.Automation.AutomationElement]::FromHandle($win.MainWindowHandle)
            $heading=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, "Search for $query | Spotify", [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase)
            if ($root.FindFirst($scope,$heading)) {
                Write-Output '{"searched":true}'
                exit
            }
            foreach ($field in $root.FindAll($scope,$edit)) {
                $pattern=$null
                if ($field.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern) -and $pattern.Current.Value -eq $query) {
                    Write-Output '{"searched":true}'
                    exit
                }
            }
        } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
    }
    Write-Output '{"searched":false}'
    exit
}
$words = Get-TrackWords $query
$chosen = $null
$attempts = 0
while ([DateTime]::UtcNow -lt $limit) {
    Start-Sleep -Milliseconds 350
    try {
        if ($chosen) {
            $playing = Get-VerifiedPlayback $chosen
            if ($playing) {
                @{ok=$true; track=$chosen; playing=$playing} | ConvertTo-Json -Compress
                exit
            }
            if ($attempts -ge 2 -or [DateTime]::UtcNow -lt $retryAt) { continue }
        }
        $result = Find-Track $words
        if (!$result -or ($chosen -and $chosen -ne $result.title)) { continue }
        $button = $result.button
        # Search may replace the row during playback. Reacquire it once,
        # invoking only an explicit Play button, never toggling Pause.
        if ($button.Current.Name -match '^Play( |$)') {
            $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        }
        if (!$chosen) { $limit = [DateTime]::UtcNow.AddSeconds(10) }
        $chosen = $result.title
        $retryAt = [DateTime]::UtcNow.AddSeconds(4)
        $attempts++
    } catch [System.Windows.Automation.ElementNotAvailableException] {
        continue
    }
}
if (!$chosen) { Write-Output '{"ok":false,"reason":"no-match"}' }
else { Write-Output '{"ok":false,"reason":"unverified"}' }
