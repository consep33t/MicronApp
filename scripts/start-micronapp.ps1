<#
.SYNOPSIS
    One-command portable launcher for micronApp (AI IoT Desktop IDE) on Windows.
.DESCRIPTION
    Starts the Python MCP Engine (127.0.0.1:8765) and Desktop UI (http://localhost:1420)
    and automatically opens the authenticated workspace URL in your default browser.
#>

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$EngineVenvPy = Join-Path $RepoRoot "services\mcp-engine\.venv\Scripts\python.exe"
$DesktopDir = Join-Path $RepoRoot "apps\desktop"
$LockFile = Join-Path $env:LOCALAPPDATA "micronApp\engine.lock.json"

if (-not (Test-Path $EngineVenvPy)) {
    Write-Host "[micronApp] Python venv not found. Bootstrapping via uv..." -ForegroundColor Yellow
    Push-Location (Join-Path $RepoRoot "services\mcp-engine")
    uv sync --python 3.12
    uv pip install --python .venv\Scripts\python.exe -e . --no-deps
    Pop-Location
}

if (-not (Test-Path (Join-Path $DesktopDir "node_modules"))) {
    Write-Host "[micronApp] Installing Desktop UI dependencies..." -ForegroundColor Yellow
    Push-Location $DesktopDir
    npm.cmd install
    Pop-Location
}

Write-Host "[micronApp] Starting Python MCP Engine..." -ForegroundColor Cyan
$engineProc = Start-Process -FilePath $EngineVenvPy -ArgumentList "-m", "mcp_engine.server", "--workspace", $RepoRoot, "--port", "8765" -PassThru

Write-Host "[micronApp] Starting Desktop UI dev server..." -ForegroundColor Cyan
$uiProc = Start-Process -FilePath "npm.cmd" -ArgumentList "run", "dev" -WorkingDirectory $DesktopDir -PassThru

Start-Sleep -Seconds 3
if (Test-Path $LockFile) {
    $token = (Get-Content -Raw $LockFile | ConvertFrom-Json).token
    $url = "http://localhost:1420/?token=$token"
    Write-Host "[micronApp] Ready! Opening $url" -ForegroundColor Green
    Start-Process $url
} else {
    Write-Host "[micronApp] Engine started; open http://localhost:1420 once ready." -ForegroundColor Yellow
}

Write-Host "Press Enter to stop micronApp..."
Read-Host | Out-Null
Stop-Process -Id $engineProc.Id, $uiProc.Id -Force -ErrorAction SilentlyContinue
