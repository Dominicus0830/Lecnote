# 설치 파일(NSIS) 빌드: daemon·MCP 서버 릴리스 빌드 → app/src-tauri/binaries에 대상 이름으로 복사 → pdfium.dll 복사 → tauri build
# 쓰기: PowerShell에서  .\scripts\build-installer.ps1   (결과: E:\ct\lecnote\release\bundle\nsis\lecnote_*_x64-setup.exe)
# 5.1에서 'Stop'이면 cargo·pnpm이 stderr에 쓰는 진행 메시지도 오류로 멈춘다. 실패는 $LASTEXITCODE로 본다
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not $env:VULKAN_SDK) { $env:VULKAN_SDK = 'C:\VulkanSDK\1.4.363.0' }

Set-Location $root
cargo build --release -p lecnote-daemon -p lecnote-mcp
if ($LASTEXITCODE) { throw 'cargo build 실패' }

$triple = (rustc -vV | Select-String '^host: (.+)$').Matches[0].Groups[1].Value
$target = (cargo metadata --format-version 1 --no-deps | ConvertFrom-Json).target_directory
$bin = Join-Path $root 'app\src-tauri\binaries'
New-Item -ItemType Directory -Force $bin | Out-Null
foreach ($n in 'lecnote-daemon', 'lecnote-mcp') {
  Copy-Item (Join-Path $target "release\$n.exe") (Join-Path $bin "$n-$triple.exe") -Force
}
Copy-Item (Join-Path $root 'vendor\pdfium\bin\pdfium.dll') (Join-Path $root 'app\src-tauri\pdfium.dll') -Force

Set-Location (Join-Path $root 'app')
pnpm tauri build
if ($LASTEXITCODE) { throw 'tauri build 실패' }
Get-ChildItem (Join-Path $target 'release\bundle\nsis') -Filter *.exe | Select-Object FullName, Length
