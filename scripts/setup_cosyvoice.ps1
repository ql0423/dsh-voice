<#
.SYNOPSIS
  一键准备 CosyVoice 本地引擎（Windows）。

.DESCRIPTION
  做四件事，每步都可重复执行（已完成的会跳过）：
    1. 检查 Python 3.10；
    2. 建虚拟环境并装 CUDA 版 PyTorch（cu128，适配 RTX 50 系）；
    3. 克隆 CosyVoice 仓库与子模块，装其余依赖；
    4. 用 ModelScope 拉模型。

  它不碰系统 Python，所有东西都在插件目录的 engine\ 下，删掉即还原。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\setup_cosyvoice.ps1
  powershell -ExecutionPolicy Bypass -File scripts\setup_cosyvoice.ps1 -ModelName Fun-CosyVoice3-0.5B-2512
#>
param(
  [string]$Python = "",
  [string]$EngineDir = "",
  [string]$RepoDir = "",
  [string]$VenvDir = "",
  [string]$ModelName = "Fun-CosyVoice3-0.5B-2512",
  [string]$ModelDir = "",
  [string]$TorchVersion = "2.11.0+cu128",
  [switch]$SkipTorch,
  [switch]$SkipModel
)

$ErrorActionPreference = "Stop"
$pluginRoot = Split-Path -Parent $PSScriptRoot
if (-not $EngineDir) { $EngineDir = Join-Path $pluginRoot "engine" }
if (-not $VenvDir) { $VenvDir = Join-Path $EngineDir "venv" }
if (-not $ModelDir) { $ModelDir = Join-Path $EngineDir "models\$ModelName" }

function Write-Step($text) { Write-Host "`n=== $text ===" -ForegroundColor Cyan }
function Write-Ok($text) { Write-Host "  OK  $text" -ForegroundColor Green }
function Write-Warn2($text) { Write-Host "  !!  $text" -ForegroundColor Yellow }

New-Item -ItemType Directory -Force $EngineDir | Out-Null

# ── 1. Python 3.10 ──────────────────────────────────────────────────────────
Write-Step "1/4 检查 Python 3.10"
if (-not $Python) {
  $candidates = @()
  $candidates += Get-ChildItem "$env:LOCALAPPDATA\Programs\Python" -Directory -ErrorAction SilentlyContinue |
    Where-Object Name -like "Python310*" | ForEach-Object { Join-Path $_.FullName "python.exe" }
  $candidates += "C:\Program Files\Python310\python.exe"
  $candidates += (Get-Command python3.10 -ErrorAction SilentlyContinue).Source
  $Python = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
}
if (-not $Python -or -not (Test-Path $Python)) {
  throw "找不到 Python 3.10。先装：winget install --id Python.Python.3.10 -e --silent  然后重跑本脚本。"
}
$version = & $Python -c "import sys;print('%d.%d' % sys.version_info[:2])"
if ($version -ne "3.10") { Write-Warn2 "检测到 Python $version，CosyVoice 官方推荐 3.10，可能装不上 pynini 之类的依赖。" }
Write-Ok "$Python ($version)"

# ── 2. venv + torch ─────────────────────────────────────────────────────────
Write-Step "2/4 虚拟环境与 CUDA PyTorch"
$venvPython = Join-Path $VenvDir "Scripts\python.exe"
if (-not (Test-Path $venvPython)) {
  & $Python -m venv $VenvDir
  Write-Ok "venv: $VenvDir"
} else {
  Write-Ok "venv 已存在"
}
& $venvPython -m pip install --upgrade pip | Out-Null

if (-not $SkipTorch) {
  $hasTorch = & $venvPython -c "import torch;print(torch.version.cuda or 'cpu')" 2>$null
  if ($hasTorch -and $hasTorch -ne "cpu") {
    Write-Ok "已有 CUDA 版 torch（$hasTorch）"
  } else {
    # 走阿里云镜像 + curl 断点续传：pip 直连 download.pytorch.org 在国内常常卡在几 MB。
    # 中途失败直接重跑本脚本，会从断点接着下。
    $mirror = "https://mirrors.aliyun.com/pytorch-wheels/cu128"
    $wheels = @()
    foreach ($pkg in @("torch", "torchaudio")) {
      $name = "$pkg-$TorchVersion-cp310-cp310-win_amd64.whl"
      $local = Join-Path $EngineDir $name
      $need = -not (Test-Path $local) -or ((Get-Item $local).Length -lt 100MB)
      if ($need) {
        $url = "$mirror/" + ($name -replace '\+', '%2B')
        Write-Host "  下载 $name（约 2.5GB，支持断点续传）..." -ForegroundColor DarkGray
        curl.exe -L -C - --retry 5 --retry-delay 3 -o $local $url
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path $local)) {
          throw "下载失败：$url`n网络受限时可手动下载该文件放到 $local，再重跑本脚本。"
        }
      }
      Write-Ok "$name ($([math]::Round((Get-Item $local).Length/1MB))MB)"
      $wheels += $local
    }
    & $venvPython -m pip install --force-reinstall --no-deps @wheels
    if ($LASTEXITCODE -ne 0) { throw "torch 本地安装失败" }
    Write-Ok "torch 安装完成"
  }
}

# ── 3. 仓库与依赖 ───────────────────────────────────────────────────────────
Write-Step "3/4 CosyVoice 仓库与依赖"
if (-not $RepoDir) {
  $RepoDir = Join-Path $EngineDir "CosyVoice"
  if (-not (Test-Path (Join-Path $RepoDir "cosyvoice"))) {
    git clone --recursive --depth 1 https://github.com/FunAudioLLM/CosyVoice.git $RepoDir
    if ($LASTEXITCODE -ne 0) { throw "git clone 失败，检查网络/代理" }
  }
}
if (-not (Test-Path (Join-Path $RepoDir "cosyvoice"))) { throw "仓库不完整：$RepoDir" }
Write-Ok "仓库: $RepoDir"

$reqSource = Join-Path $RepoDir "requirements.txt"
$reqFiltered = Join-Path $EngineDir "requirements-win.txt"
$reqNoWhisper = Join-Path $EngineDir "requirements-win-nowhisper.txt"
# 去掉 torch/torchaudio 固定版本与 linux-only 行：torch 我们自己装 CUDA 版，
# deepspeed / tensorrt 这些只在 Linux 有意义。
$reqLines = Get-Content $reqSource | Where-Object {
  $_ -notmatch '^\s*--' -and
  $_ -notmatch '^\s*torch==' -and
  $_ -notmatch '^\s*torchaudio==' -and
  $_ -notmatch "sys_platform == 'linux'"
}
$reqLines | Set-Content -Encoding ASCII $reqFiltered
$reqLines | Where-Object { $_ -notmatch '^\s*openai-whisper' } | Set-Content -Encoding ASCII $reqNoWhisper

# openai-whisper 只有 sdist，且 setup.py 里 import pkg_resources：
# pip 默认的隔离构建环境里 setuptools 太新，会直接 ModuleNotFoundError。
# 所以先装好 setuptools/wheel，再对 whisper 关掉构建隔离单独装。
$whisperSpec = ($reqLines | Where-Object { $_ -match '^\s*openai-whisper' } | Select-Object -First 1)
if ($whisperSpec) { $whisperSpec = $whisperSpec.Trim() }

Write-Host "  安装其余依赖（onnxruntime / transformers / wetext …）..." -ForegroundColor DarkGray
& $venvPython -m pip install "setuptools<80" wheel
& $venvPython -m pip install -r $reqNoWhisper
if ($LASTEXITCODE -ne 0) {
  Write-Warn2 "依赖安装有失败项。"
  throw "依赖安装失败：$reqNoWhisper"
}

if ($whisperSpec) {
  Write-Host "  单独安装 $whisperSpec（关闭构建隔离）..." -ForegroundColor DarkGray
  & $venvPython -m pip install $whisperSpec --no-build-isolation
  if ($LASTEXITCODE -ne 0) {
    Write-Warn2 "openai-whisper 安装失败：CosyVoice 的 frontend.py 顶层 import whisper，缺它无法推理。"
    Write-Warn2 "手动重试：$venvPython -m pip install $whisperSpec --no-build-isolation"
    throw "openai-whisper 安装失败"
  }
}
Write-Ok "依赖安装完成"

# ── 4. 模型 ─────────────────────────────────────────────────────────────────
Write-Step "4/4 下载模型 $ModelName"
if ($SkipModel) {
  Write-Ok "跳过模型下载"
} elseif (Test-Path (Join-Path $ModelDir "cosyvoice3.yaml")) {
  Write-Ok "模型已存在: $ModelDir"
} elseif (Test-Path (Join-Path $ModelDir "cosyvoice2.yaml")) {
  Write-Ok "模型已存在: $ModelDir"
} else {
  & $venvPython -m pip install modelscope
  $modelId = if ($ModelName -like "*CosyVoice3*") { "FunAudioLLM/$ModelName" } else { "iic/$ModelName" }
  Write-Host "  从 ModelScope 拉取 $modelId → $ModelDir" -ForegroundColor DarkGray
  & $venvPython (Join-Path $PSScriptRoot "download_model.py") --model-id $modelId --local-dir $ModelDir
  if ($LASTEXITCODE -ne 0) { throw "模型下载失败：$modelId（可手动用 modelscope 下载后把 -ModelDir 指向它）" }
  Write-Ok "模型: $ModelDir"
}

Write-Step "完成"
Write-Host @"
把下面两项填进 DSH 设置 → 视频配音 → CosyVoice：

  模型目录：$ModelDir
  仓库路径：$RepoDir

然后在同一页点「启动服务」。
"@ -ForegroundColor Green