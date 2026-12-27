# Starts everything: the server and dashboard in Docker, then the print program here.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

function Assert-Ok($what) { if ($LASTEXITCODE -ne 0) { throw "$what failed. See the messages above." } }

docker version --format '{{.Server.Version}}' | Out-Null
Assert-Ok 'Reaching Docker (is Docker Desktop open?)'

$sumatra = Get-ChildItem 'tools\SumatraPDF' -Filter 'SumatraPDF*.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $sumatra) {
    throw 'SumatraPDF is missing. Download the 64-bit portable zip from https://www.sumatrapdfreader.org/download-free-pdf-viewer and unzip it into tools\SumatraPDF.'
}

if (-not (Test-Path .env)) {
    $bytes = New-Object byte[] 32
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    $random.GetBytes($bytes)
    $token = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    # PRINT_MODE=test saves files. PRINT_MODE=real uses paper.
    [IO.File]::WriteAllText("$PWD\.env", "AGENT_TOKEN=$token`nPRINT_MODE=test`n")
}

docker compose up -d --build --wait
Assert-Ok 'Starting the server'

docker run --rm -v "${PWD}\print-agent:/src" -v printingautomation-gocache:/go -w /src `
    -e GOOS=windows -e CGO_ENABLED=0 -e GOCACHE=/go/cache golang:1.27 `
    go build -trimpath -ldflags '-s -w' -o print-agent.exe .
Assert-Ok 'Building the print program (is it already running?)'

Write-Host 'Dashboard: http://localhost:8090'
.\print-agent\print-agent.exe serve --env .env --sumatra $sumatra.FullName --output-dir test-output
exit $LASTEXITCODE
