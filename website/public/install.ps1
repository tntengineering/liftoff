# LiftOff 1-Command Windows PowerShell Bootstrap
# Usage:
#   irm https://tntengineering.github.io/liftoff/install.ps1 | iex

$ErrorActionPreference = "Stop"

Write-Host "==> Checking Node.js >= 22.13 on Windows..." -ForegroundColor Cyan
$nodeOk = $false
if (Get-Command node -ErrorAction SilentlyContinue) {
  $ver = (node -v).TrimStart("v")
  $parts = $ver.Split(".")
  $maj = [int]$parts[0]
  $min = [int]$parts[1]
  if ($maj -gt 22 -or ($maj -eq 22 -and $min -ge 13)) {
    $nodeOk = $true
    Write-Host "    Found Node.js v$ver" -ForegroundColor Green
  }
}

if (-not $nodeOk) {
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    Write-Host "==> Installing Node.js LTS via winget..." -ForegroundColor Yellow
    winget install --id OpenJS.NodeJS.LTS -e --source winget --accept-package-agreements --accept-source-agreements
  } else {
    Write-Error "Node.js >= 22.13 is required. Install from https://nodejs.org and re-run."
    exit 1
  }
}

$gitBashPaths = @(
  "$env:ProgramFiles\Git\bin\bash.exe",
  "${env:ProgramFiles(x86)}\Git\bin\bash.exe",
  "$env:LOCALAPPDATA\Programs\Git\bin\bash.exe"
)
$hasGitBash = $false
foreach ($p in $gitBashPaths) {
  if (Test-Path $p) {
    $hasGitBash = $true
    break
  }
}

if (-not $hasGitBash -and (Get-Command winget -ErrorAction SilentlyContinue)) {
  Write-Host "==> Installing Git for Windows (POSIX shell bridge for cloud provisioners)..." -ForegroundColor Yellow
  winget install --id Git.Git -e --source winget --accept-package-agreements --accept-source-agreements
}

Write-Host "==> Registering LiftOff MCP across Claude Desktop, Claude Code, Codex & Gemini..." -ForegroundColor Cyan
npx.cmd --yes @tntgrowth/liftoff@latest install-mcp

Write-Host ""
Write-Host "LiftOff is ready on Windows! Run 'npx @tntgrowth/liftoff@latest' for the interactive wizard, 'npx @tntgrowth/liftoff@latest setup' for the browser studio, or ask Claude Code / Codex Desktop to launch your cloud VM." -ForegroundColor Green
