# 음성 인식 속도 실험: 같은 10분 구간(Lecture_05 10:00~20:00)을 설정별로 인식하고 정답지 대비 CER을 낸다
# 쓰기: .\scripts\stt-speed.ps1 <이름=환경변수;...> ...   예) .\scripts\stt-speed.ps1 'b5' 'b3=LECNOTE_BEAM=3'
# 모델 바꾸기: 'q5=BENCH_MODEL=E:\Project\RustroverProjects\lecnote\models\ggml-large-v3-q5_0.bin'
# 결과: bench\<이름>_600-1200.txt/.log, 마지막에 표
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not $env:VULKAN_SDK) { $env:VULKAN_SDK = 'C:\VulkanSDK\1.4.363.0' }
Set-Location $root
cargo build -p lecnote-stt --release --example bench --example cer 2>&1 | Select-String '^error'
$target = (cargo metadata --format-version 1 --no-deps | ConvertFrom-Json).target_directory
$bench = Join-Path $target 'release\examples\bench.exe'
$cer = Join-Path $target 'release\examples\cer.exe'
$model = Join-Path $root 'models\ggml-large-v3.bin'
$media = Join-Path $root 'videos\Lecture_05_Selection_and_Repetition.mp4'
$ref = Join-Path $root 'bench\reference_600-1200.txt'
$rows = @()
foreach ($spec in $args) {
  $name, $vars = $spec -split '=', 2
  # 설정마다 환경변수를 새로
  Remove-Item Env:LECNOTE_BEAM, Env:BENCH_MODEL -ErrorAction SilentlyContinue
  if ($vars) { foreach ($kv in $vars -split ';') { $k, $v = $kv -split '=', 2; Set-Item "Env:$k" $v } }
  $txt = Join-Path $root "bench\$name`_600-1200.txt"
  $log = Join-Path $root "bench\$name`_600-1200.log"
  $m = if ($env:BENCH_MODEL) { $env:BENCH_MODEL } else { $model }
  & $bench $m $media 600 600 > $txt 2> $log
  $res = (Select-String -Path $log -Pattern '\[result\]').Line
  $min = if ($res -match '1시간 환산 ([\d.]+)분') { $Matches[1] } else { '?' }
  $c = (& $cer $ref $txt) -replace '\s+\(.*$', ''
  $rows += [pscustomobject]@{ 설정 = $name; '1시간 환산(분)' = $min; CER = $c }
}
$rows | Format-Table -AutoSize | Out-String
