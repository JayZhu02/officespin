[CmdletBinding()]
param(
    [switch]$Foreground,
    [switch]$EnsureSpotify,
    [ValidateRange(5, 180)][int]$HealthTimeoutSeconds = 30
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$entryScript = Join-Path $repoRoot "dist\index.js"
if (-not (Test-Path -LiteralPath $entryScript)) {
    throw "Build artifact not found at $entryScript. Run 'npm run build' first."
}

function Read-DotEnvValue {
    param(
        [string]$EnvPath,
        [string]$Key,
        [string]$DefaultValue
    )
    if (-not (Test-Path -LiteralPath $EnvPath)) {
        return $DefaultValue
    }
    foreach ($line in Get-Content -LiteralPath $EnvPath -ErrorAction SilentlyContinue) {
        if ($line -match "^\s*#") { continue }
        if ($line -match "^\s*$([regex]::Escape($Key))\s*=\s*(.+?)\s*$") {
            $value = $Matches[1].Trim().Trim('"').Trim("'")
            if (-not [string]::IsNullOrWhiteSpace($value)) {
                return $value
            }
        }
    }
    return $DefaultValue
}

function Test-JukeboxHealth {
    param([string]$Url)
    try {
        $response = Invoke-WebRequest -Uri $Url -Method Get -TimeoutSec 2 -UseBasicParsing -ErrorAction Stop
        if ($response.StatusCode -ne 200) {
            return $null
        }
        $payload = $response.Content | ConvertFrom-Json
        if ($null -ne $payload -and $payload.ok -eq $true) {
            return $payload
        }
        return $null
    } catch {
        return $null
    }
}

function Start-SpotifyIfNeeded {
    $running = @(Get-Process -Name "Spotify" -ErrorAction SilentlyContinue)
    if ($running.Count -gt 0) {
        return "already_running"
    }
    $candidates = @(
        (Join-Path $env:APPDATA "Spotify\Spotify.exe"),
        (Join-Path $env:LOCALAPPDATA "Microsoft\WindowsApps\Spotify.exe")
    )
    foreach ($candidate in $candidates) {
        if (-not [string]::IsNullOrWhiteSpace($candidate) -and (Test-Path -LiteralPath $candidate)) {
            try {
                Start-Process -FilePath $candidate -WindowStyle Minimized | Out-Null
                return "started"
            } catch {
                # Fall through to next candidate
            }
        }
    }
    return "not_found"
}

$spotifyState = "skipped"
if ($EnsureSpotify) {
    $spotifyState = Start-SpotifyIfNeeded
}

$envFile = Join-Path $repoRoot ".env"
$serverHost = Read-DotEnvValue -EnvPath $envFile -Key "SERVER_HOST" -DefaultValue "127.0.0.1"
$portRaw = Read-DotEnvValue -EnvPath $envFile -Key "PORT" -DefaultValue "3000"
$port = 3000
if (-not [int]::TryParse($portRaw, [ref]$port) -or $port -lt 1 -or $port -gt 65535) {
    $port = 3000
}
$healthUrl = "http://${serverHost}:${port}/health"

$existingHealth = Test-JukeboxHealth -Url $healthUrl
if ($null -ne $existingHealth) {
    [pscustomobject]@{
        started        = $false
        alreadyRunning = $true
        pid            = $existingHealth.runtime.pid
        status         = $existingHealth.status
        spotify        = $spotifyState
        healthUrl      = $healthUrl
    } | ConvertTo-Json
    return
}

$listeners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
if ($listeners.Count -gt 0) {
    $ownerPids = @($listeners | Select-Object -ExpandProperty OwningProcess -Unique)
    throw "Port $port is already occupied by PID(s) $($ownerPids -join ', ') and did not respond to $healthUrl."
}

$nodeCommand = Get-Command node -ErrorAction Stop
$nodePath = $nodeCommand.Source

if ($Foreground) {
    Push-Location $repoRoot
    try {
        & $nodePath $entryScript
        exit $LASTEXITCODE
    } finally {
        Pop-Location
    }
}

$logDir = Join-Path $repoRoot ".runtime\logs"
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$stdoutLog = Join-Path $logDir "local-launcher.out.log"
$stderrLog = Join-Path $logDir "local-launcher.err.log"

$process = Start-Process `
    -FilePath $nodePath `
    -ArgumentList @("dist/index.js") `
    -WorkingDirectory $repoRoot `
    -WindowStyle Hidden `
    -RedirectStandardOutput $stdoutLog `
    -RedirectStandardError $stderrLog `
    -PassThru

$deadline = (Get-Date).AddSeconds($HealthTimeoutSeconds)
$health = $null
while ((Get-Date) -lt $deadline) {
    if ($process.HasExited) {
        throw "Jukebox process exited prematurely with code $($process.ExitCode). Check $stderrLog."
    }
    $health = Test-JukeboxHealth -Url $healthUrl
    if ($null -ne $health) {
        break
    }
    Start-Sleep -Milliseconds 400
}

if ($null -eq $health) {
    if (-not $process.HasExited) {
        Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
    }
    throw "Jukebox failed to pass health check at $healthUrl within ${HealthTimeoutSeconds}s. Check $stderrLog."
}

[pscustomobject]@{
    started        = $true
    alreadyRunning = $false
    pid            = $process.Id
    status         = $health.status
    spotify        = $spotifyState
    healthUrl      = $healthUrl
    stdoutLog      = $stdoutLog
    stderrLog      = $stderrLog
} | ConvertTo-Json
