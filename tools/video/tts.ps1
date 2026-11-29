# Makes one WAV per cue with the Windows Indian-English voices (Heera, Ravi) and writes their lengths.
param([string]$CuesPath = "$PSScriptRoot\cues.json", [string]$Out = "$PSScriptRoot\out\audio")
New-Item -ItemType Directory -Force $Out | Out-Null
$cat = New-Object -ComObject SAPI.SpObjectTokenCategory
$cat.SetId('HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Speech_OneCore\Voices', $false)
$tokens = @{}
foreach ($t in $cat.EnumerateTokens()) { $tokens[$t.GetDescription()] = $t }
function Find-Voice([string]$name) { foreach ($k in $tokens.Keys) { if ($k -like "*$name*") { return $tokens[$k] } }; throw "voice $name not found" }
$heera = Find-Voice 'Heera'; $ravi = Find-Voice 'Ravi'
$raw = Get-Content $CuesPath -Raw -Encoding UTF8
$cues = @(ConvertFrom-Json $raw | ForEach-Object { $_ })
$lengths = @{}
foreach ($c in $cues) {
  $file = Join-Path $Out "$($c.id).wav"
  $v = New-Object -ComObject SAPI.SpVoice
  $fs = New-Object -ComObject SAPI.SpFileStream
  $fmt = New-Object -ComObject SAPI.SpAudioFormat
  $fmt.Type = 38   # 48 kHz 16-bit mono
  $fs.Format = $fmt
  $fs.Open($file, 3, $false)
  $v.AudioOutputStream = $fs
  $text = [System.Security.SecurityElement]::Escape($c.say)
  switch ($c.voice) {
    'worker'  { $v.Voice = $ravi;  $v.Rate = 0; [void]$v.Speak("<pitch middle='-2'>$text</pitch>", 8) }
    'payday'  { $v.Voice = $heera; $v.Rate = 0;  [void]$v.Speak("<pitch middle='6'>$text</pitch>", 8) }
    default   { $v.Voice = $heera; $v.Rate = 0;  [void]$v.Speak($text, 0) }
  }
  $fs.Close()
  $bytes = (Get-Item $file).Length - 44
  $lengths[$c.id] = [math]::Round($bytes / (48000 * 2), 3)
}
$lengths | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $Out 'lengths.json')
"made $($cues.Count) clips; total $([math]::Round(($lengths.Values | Measure-Object -Sum).Sum,1)) s"
