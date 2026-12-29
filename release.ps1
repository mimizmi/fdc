<#
.SYNOPSIS
  FDC (Financial Decision Console) 一键版本发布脚本（支持本地打包直传或 GitHub Actions 云端打包发布）

.EXAMPLE
  .\release.ps1 -Version 0.1.0 -Cloud -Notes "首个雏形版本：支持同花顺多账号并发池、双模选股与自动更新"
  .\release.ps1 -Bump patch -Notes "优化数学公式打分与K线显示"
#>
param(
  [string]$Version = "",
  [ValidateSet("patch", "minor", "major", "")]
  [string]$Bump = "",
  [string]$Notes = "",
  [switch]$Cloud,
  [switch]$Draft
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
  throw "未检测到 gh CLI，请先安装并登录 GitHub CLI。"
}
gh auth status | Out-Null

$PkgPath = Join-Path $Root "package.json"
$CurrentVer = (Get-Content $PkgPath -Raw -Encoding UTF8 | ConvertFrom-Json).version

if (-not $Version) {
  if (-not $Bump) {
    throw "请指定 -Version (如 0.1.1) 或 -Bump (patch|minor|major)。当前版本: $CurrentVer"
  }
  $parts = $CurrentVer.Split(".") | ForEach-Object { [int]$_ }
  switch ($Bump) {
    "major" { $parts[0] += 1; $parts[1] = 0; $parts[2] = 0 }
    "minor" { $parts[1] += 1; $parts[2] = 0 }
    "patch" { $parts[2] += 1 }
  }
  $Version = "$($parts[0]).$($parts[1]).$($parts[2])"
}

$Version = $Version.TrimStart("v", "V")
$Tag = "v$Version"

if ($Version -ne $CurrentVer) {
  $raw = Get-Content $PkgPath -Raw -Encoding UTF8
  $updated = [regex]::Replace($raw, '("version"\s*:\s*")[^"]+(")', "`${1}$Version`${2}", 1)
  [System.IO.File]::WriteAllText($PkgPath, $updated, [System.Text.UTF8Encoding]::new($false))
}

$ReleaseNotes = if ($Notes) { $Notes } else { "FDC 扶摇金融决策台 $Tag 更新版本（支持客户端内一键自动检测与更新）。" }

if ($Cloud) {
  Write-Host "[1/2] 提交版本 $Tag 并推送到 GitHub..." -ForegroundColor Cyan
  git add -A
  if (git status --porcelain) {
    git commit -m "release: $Tag"
  }
  if (-not (git tag -l $Tag)) {
    git tag -a $Tag -m "FDC $Tag"
  }
  git push -u origin HEAD
  git push origin $Tag
  Write-Host "[2/2] 已触发 GitHub Actions 云端打包并自动发布 Release $Tag！" -ForegroundColor Green
  Write-Host "查看构建进度: gh run list --limit 3 或 https://github.com/mimizmi/fdc/actions" -ForegroundColor Yellow
  exit 0
}

Write-Host "[1/4] 本地构建 FDC Windows 安装包与 latest.yml..." -ForegroundColor Cyan
pnpm pack:win

$DistDir = Join-Path $Root "dist-release"
$SetupExe = Join-Path $DistDir "FDC-Setup-$Version.exe"
$Blockmap = "$SetupExe.blockmap"
$LatestYml = Join-Path $DistDir "latest.yml"

foreach ($f in @($SetupExe, $Blockmap, $LatestYml)) {
  if (-not (Test-Path $f)) {
    throw "未找到打包产物: $f"
  }
}

Write-Host "[2/4] 提交 Git Tag $Tag..." -ForegroundColor Cyan
git add -A
if (git status --porcelain) {
  git commit -m "release: $Tag"
}
if (-not (git tag -l $Tag)) {
  git tag -a $Tag -m "FDC $Tag"
}
git push -u origin HEAD
git push origin $Tag

Write-Host "[3/4] 通过 gh 上传 GitHub Release 资产..." -ForegroundColor Cyan
$ghArgs = @("release", "create", $Tag, $SetupExe, $Blockmap, $LatestYml, "--title", "FDC $Tag", "--notes", $ReleaseNotes)
if ($Draft) { $ghArgs += "--draft" }
& gh @ghArgs

Write-Host "[4/4] 发布完成！" -ForegroundColor Green
