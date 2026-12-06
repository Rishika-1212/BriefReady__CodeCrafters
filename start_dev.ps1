<#
.SYNOPSIS
Launch BriefReady v2 local development stack: FastAPI backend, async background worker, and Vite frontend.
#>
$ErrorActionPreference = "Stop"

$Root = $PSScriptRoot
$VenvPython = Join-Path $Root ".venv\Scripts\python.exe"
if (-not (Test-Path $VenvPython)) {
    throw "Python venv not found at $VenvPython. Create it and install requirements first."
}

$BackendDir = Join-Path $Root "backend"
$FrontendDir = Join-Path $Root "frontend"

Write-Host "Starting BriefReady v2 local stack..." -ForegroundColor Green
Write-Host "  Backend API : http://127.0.0.1:8000  (Docs: http://127.0.0.1:8000/docs)"
Write-Host "  Worker      : python -m app.worker.run (scope check + embeddings + 7d auto-accept)"
Write-Host "  Frontend    : http://localhost:5173"
Write-Host "Press Ctrl+C to stop all services." -ForegroundColor Yellow

$procs = @()
try {
    $env:PYTHONPATH = $BackendDir

    $apiProc = Start-Process -FilePath $VenvPython `
        -ArgumentList "-m", "uvicorn", "app.main:app", "--reload", "--host", "127.0.0.1", "--port", "8000" `
        -WorkingDirectory $BackendDir `
        -NoNewWindow -PassThru
    $procs += $apiProc

    $workerProc = Start-Process -FilePath $VenvPython `
        -ArgumentList "-m", "app.worker.run" `
        -WorkingDirectory $BackendDir `
        -NoNewWindow -PassThru
    $procs += $workerProc

    $viteProc = Start-Process -FilePath "npm.cmd" `
        -ArgumentList "run", "dev", "--", "--port", "5173" `
        -WorkingDirectory $FrontendDir `
        -NoNewWindow -PassThru
    $procs += $viteProc

    Wait-Process -Id ($procs | ForEach-Object { $_.Id })
}
finally {
    Write-Host "`nShutting down BriefReady v2 services..." -ForegroundColor Cyan
    foreach ($p in $procs) {
        if ($p -and -not $p.HasExited) {
            Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
        }
    }
}
