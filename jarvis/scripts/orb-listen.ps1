# A bounded, user-initiated dictation turn. No audio leaves Windows.
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
if ($args -contains '-Check') {
  [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | ForEach-Object {$_.Culture.Name}
  exit
}
try {
  $engine=[System.Speech.Recognition.SpeechRecognitionEngine]::new()
  $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
  $engine.InitialSilenceTimeout=[TimeSpan]::FromSeconds(8)
  $engine.EndSilenceTimeout=[TimeSpan]::FromMilliseconds(580)
  $engine.EndSilenceTimeoutAmbiguous=[TimeSpan]::FromMilliseconds(940)
  $engine.SetInputToDefaultAudioDevice()
  Register-ObjectEvent $engine SpeechHypothesized -SourceIdentifier hypothesis | Out-Null
  Register-ObjectEvent $engine RecognizeCompleted -SourceIdentifier done | Out-Null
  $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Single)
  [Console]::WriteLine('{"kind":"ready"}')
  $watch=[Diagnostics.Stopwatch]::StartNew()
  while($watch.Elapsed.TotalSeconds -lt 30) {
    foreach($event in @(Get-Event)){
      $r=$event.SourceEventArgs.Result
      if($event.SourceIdentifier -eq 'done'){
        if(!$r -or [string]::IsNullOrWhiteSpace($r.Text) -or $r.Confidence -lt 0.35){
          [Console]::WriteLine('{"kind":"error","text":"I missed that. Check your input device and speak again."}')
        }else{
          $kind=if($r.Confidence -lt 0.62){'review'}else{'final'}
          [Console]::WriteLine((@{kind=$kind;text=$r.Text}|ConvertTo-Json -Compress))
        }
        exit
      }
      if($r){ [Console]::WriteLine((@{kind='partial';text=$r.Text}|ConvertTo-Json -Compress)) }
      Remove-Event -EventIdentifier $event.EventIdentifier
    }
    [Console]::WriteLine((@{kind='level';level=$engine.AudioLevel}|ConvertTo-Json -Compress))
    Start-Sleep -Milliseconds 85
  }
  [Console]::WriteLine('{"kind":"error","text":"Voice timed out. Tap the mic to retry."}')
} catch {
  [Console]::WriteLine('{"kind":"error","text":"Allow desktop microphone access in Windows Settings and install your speech language."}')
} finally {
  if($engine){$engine.Dispose()}
}
