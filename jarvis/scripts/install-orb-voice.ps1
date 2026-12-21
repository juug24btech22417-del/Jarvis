# Optional per-user Windows English speech engine. No cloud inference credentials.
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'Jarvis\Voice'
$python = Join-Path $root 'env\Scripts\python.exe'
$dir = Join-Path $root 'base.en'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
if (!(Test-Path -LiteralPath $python)) {
    py -3.11 -m venv (Join-Path $root 'env')
    if ($LASTEXITCODE) { throw 'Install Python 3.11 with the Windows py launcher first.' }
}
& $python -m pip install --only-binary=:all: faster-whisper==1.2.1 sounddevice==0.5.6 webrtcvad-wheels==2.0.14.post1
if ($LASTEXITCODE) { throw 'Speech dependency installation failed.' }
$revision = '3d3d5dee26484f91867d81cb899cfcf72b96be6c'
$hashes = @{
    'config.json' = 'F3BC3821E9FC76A27BAE538E11AE5B677DCDD352B4600429CE7951D398569AEB'
    'tokenizer.json' = '929C5252409436DCE1B38A75D1ABBCB5E132D170D8E324E4E04ED915FA2D22DF'
    'vocabulary.txt' = 'FF77588746D3A2595D32AB5B69FFD7B95CE2441AC57533CB66FC3EB575A115CF'
    'model.bin' = '2A166925539A16005F14FF328359F9B9ADB9DC4FB631BB3B227526862E93E2EF'
}
foreach ($name in $hashes.Keys) {
    $dest = Join-Path $dir $name
    if ((Test-Path -LiteralPath $dest) -and (Get-FileHash -LiteralPath $dest).Hash -eq $hashes[$name]) { continue }
    $temp = Join-Path $dir ([IO.Path]::GetRandomFileName())
    try {
        Invoke-WebRequest -UseBasicParsing -Uri "https://huggingface.co/Systran/faster-whisper-base.en/resolve/$revision/$name" -OutFile $temp
        if ((Get-FileHash -LiteralPath $temp).Hash -ne $hashes[$name]) { throw "Unexpected model file hash for $name" }
        Move-Item -LiteralPath $temp -Destination $dest -Force
    } finally {
        if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
    }
}
Write-Output 'Speech files verified. Restart the Orb to load the local engine.'
