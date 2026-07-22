[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [ValidateRange(0.1, 1440)][double]$DurationMinutes = 10,
    [ValidateRange(1, 60)][int]$IntervalSeconds = 5,
    [string]$OutputPath,
    [ValidateSet("Observe", "Outage", "OnlineIdle", "OnlinePlaying")][string]$Scenario = "Observe"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
Import-Module (Join-Path $PSScriptRoot "lib\Runtime.psm1") -Force

$scenarioName = switch ($Scenario) {
    "Outage" { "Outage" }
    "OnlineIdle" { "OnlineIdle" }
    "OnlinePlaying" { "OnlinePlaying" }
    default { "Observe" }
}
$apiAttemptsLimit = switch ($scenarioName) {
    "Outage" { 10 }
    "OnlineIdle" { 105 }
    "OnlinePlaying" { 195 }
    default { $null }
}
$apiAttemptsGateApplicable = $null -ne $apiAttemptsLimit

function Get-SafeFileLength {
    param([AllowNull()][string]$Path, [string]$RuntimeRoot)
    if ([string]::IsNullOrWhiteSpace($Path)) { return $null }
    try {
        Assert-PathInside -Path $Path -Parent $RuntimeRoot | Out-Null
        $item = Get-Item -LiteralPath $Path -ErrorAction SilentlyContinue
        if ($null -eq $item -or $item.PSIsContainer) { return 0 }
        [long]$item.Length
    } catch {
        $null
    }
}

function Get-StructuredLogStats {
    param([Parameter(Mandatory = $true)][string]$LogRoot)

    $safeRoot = Assert-RuntimePath -Path $LogRoot
    $bytes = [long]0
    $failureEvents = 0
    $eventCounts = @{}
    $files = @(Get-ChildItem -LiteralPath $safeRoot -Filter "jukebox-*.jsonl" -File -ErrorAction SilentlyContinue)
    foreach ($file in $files) {
        $bytes += [long]$file.Length
        foreach ($line in Get-Content -LiteralPath $file.FullName -Encoding UTF8 -ErrorAction SilentlyContinue) {
            try {
                $record = $line | ConvertFrom-Json -ErrorAction Stop
                $eventCode = if ($null -eq $record.eventCode) { "" } else { [string]$record.eventCode }
                if ([string]::IsNullOrWhiteSpace($eventCode)) { continue }
                $previousCount = if ($eventCounts.ContainsKey($eventCode)) { [int]$eventCounts[$eventCode] } else { 0 }
                $eventCounts[$eventCode] = $previousCount + 1
                if ($eventCode -match '^SPOTIFY_(NETWORK_FAILURE(?:_SUMMARY)?|NETWORK_RECOVERED|CIRCUIT_OPEN|RATE_LIMITED|CONNECTIVITY_(UNREACHABLE|RESTORED))$') {
                    $failureEvents++
                }
            } catch {
                # Invalid lines are ignored here; logger validation is handled by tests/doctor.
            }
        }
    }

    [pscustomobject]@{
        Bytes         = $bytes
        FailureEvents = $failureEvents
        EventCounts   = $eventCounts
    }
}

function Get-CounterDelta {
    param([AllowNull()]$First, [AllowNull()]$Last, [Parameter(Mandatory = $true)][string]$Name)
    if ($null -eq $First -or $null -eq $Last) { return $null }
    $firstProperty = $First.PSObject.Properties[$Name]
    $lastProperty = $Last.PSObject.Properties[$Name]
    if ($null -eq $firstProperty -or $null -eq $lastProperty) { return $null }
    [long]$lastProperty.Value - [long]$firstProperty.Value
}

function Get-SafeHealthSample {
    param([string]$Url)
    try {
        $response = Invoke-WebRequest -Uri $Url -Method Get -UseBasicParsing -TimeoutSec 3 -ErrorAction Stop
        $body = $response.Content | ConvertFrom-Json -ErrorAction Stop
        $metrics = $null
        if ($null -ne $body.spotify -and $null -ne $body.spotify.metrics) {
            $metrics = [pscustomobject][ordered]@{
                apiAttempts       = $body.spotify.metrics.apiAttempts
                cacheHits         = $body.spotify.metrics.cacheHits
                coalescedReads    = $body.spotify.metrics.coalescedReads
                staleResponses    = $body.spotify.metrics.staleResponses
                circuitRejections = $body.spotify.metrics.circuitRejections
                connectivityChecks = $body.spotify.metrics.connectivityChecks
                recoveryProbes    = $body.spotify.metrics.recoveryProbes
            }
        } elseif ($null -ne $body.metrics -and $null -ne $body.metrics.spotify) {
            $metrics = $body.metrics.spotify
        }
        [ordered]@{
            httpStatus     = [int]$response.StatusCode
            status         = if ($null -eq $body.status) { "unknown" } else { [string]$body.status }
            spotifyStatus  = if ($null -eq $body.spotify) { $null } else { [string]$body.spotify.status }
            dingtalkStatus = if ($null -eq $body.dingtalk) { $null } elseif ($body.dingtalk.connected) { "connected" } elseif ($body.dingtalk.reconnecting) { "reconnecting" } else { "disconnected" }
            metrics        = $metrics
        }
    } catch {
        [ordered]@{ httpStatus = $null; status = "unreachable"; spotifyStatus = $null; dingtalkStatus = $null; metrics = $null }
    }
}

$paths = Get-JukeboxRuntimePaths
$state = Read-RuntimeState
if ($null -eq $state) {
    throw "No managed release is available to soak."
}

if ([string]::IsNullOrWhiteSpace($OutputPath)) {
    $OutputPath = Join-Path $paths.SoakRoot ((Get-Date -Format "yyyyMMdd-HHmmss") + ".jsonl")
}
$OutputPath = Assert-PathInside -Path $OutputPath -Parent $paths.SoakRoot
$summaryPath = Assert-PathInside -Path ($OutputPath + ".summary.json") -Parent $paths.SoakRoot
$urlHost = if ($state.host -eq "::1") { "[::1]" } elseif ($state.host -eq "localhost") { "127.0.0.1" } else { [string]$state.host }
$healthUrl = "http://${urlHost}:$($state.port)/health"

if ($WhatIfPreference) {
    [pscustomobject]@{
        action          = "soak"
        scenario        = $scenarioName
        durationMinutes = $DurationMinutes
        intervalSeconds = $IntervalSeconds
        expectedSamples = [Math]::Ceiling(($DurationMinutes * 60) / $IntervalSeconds)
        apiAttemptsLimit = $apiAttemptsLimit
        apiAttemptsGateApplicable = $apiAttemptsGateApplicable
        acceptanceMode  = if ($scenarioName -eq "Observe") { "observeOnly" } else { "enforced" }
        outputPath      = $OutputPath
        summaryPath     = $summaryPath
        willMutate      = $false
    } | ConvertTo-Json -Depth 4
    return
}
if (-not $PSCmdlet.ShouldProcess($OutputPath, "sample safe health and process telemetry")) {
    return
}

Initialize-RuntimeDirectories | Out-Null
if (Test-Path -LiteralPath $OutputPath) {
    throw "Soak output already exists; refusing to overwrite it."
}

$startedAt = [DateTimeOffset]::UtcNow
$deadline = $startedAt.AddMinutes($DurationMinutes)
$baselinePid = [int]$state.pid
$samples = 0
$http200 = 0
$pidStable = $true
$firstWorkingSet = $null
$lastWorkingSet = $null
$firstLogBytes = $null
$lastLogBytes = $null
$firstMetrics = $null
$lastMetrics = $null
$initialStructuredLogs = Get-StructuredLogStats -LogRoot $paths.LogsRoot

while ([DateTimeOffset]::UtcNow -lt $deadline) {
    $timestamp = [DateTimeOffset]::UtcNow
    $process = Get-Process -Id $baselinePid -ErrorAction SilentlyContinue
    $health = Get-SafeHealthSample -Url $healthUrl
    $stdoutBytes = Get-SafeFileLength -Path ([string]$state.stdoutLog) -RuntimeRoot $paths.RuntimeRoot
    $stderrBytes = Get-SafeFileLength -Path ([string]$state.stderrLog) -RuntimeRoot $paths.RuntimeRoot
    $combinedBytes = if ($null -eq $stdoutBytes -or $null -eq $stderrBytes) { $null } else { [long]$stdoutBytes + [long]$stderrBytes }
    $workingSet = if ($null -eq $process) { $null } else { [Math]::Round($process.WorkingSet64 / 1MB, 2) }
    if ($null -eq $firstWorkingSet -and $null -ne $workingSet) { $firstWorkingSet = $workingSet }
    if ($null -ne $workingSet) { $lastWorkingSet = $workingSet }
    if ($null -eq $firstLogBytes -and $null -ne $combinedBytes) { $firstLogBytes = $combinedBytes }
    if ($null -ne $combinedBytes) { $lastLogBytes = $combinedBytes }
    if ($null -eq $process) { $pidStable = $false }
    if ($health.httpStatus -eq 200) { $http200++ }
    if ($null -ne $health.metrics) {
        if ($null -eq $firstMetrics) { $firstMetrics = $health.metrics }
        $lastMetrics = $health.metrics
    }

    $sample = [ordered]@{
        timestamp      = $timestamp.ToString("o")
        releaseId      = [string]$state.releaseId
        pid            = $baselinePid
        pidAlive       = $null -ne $process
        workingSetMiB  = $workingSet
        handles        = if ($null -eq $process) { $null } else { $process.HandleCount }
        stdoutOffset   = $stdoutBytes
        stderrOffset   = $stderrBytes
        health         = $health
    }
    $jsonLine = $sample | ConvertTo-Json -Depth 7 -Compress
    [System.IO.File]::AppendAllText($OutputPath, $jsonLine + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
    $samples++

    $remainingMs = ($deadline - [DateTimeOffset]::UtcNow).TotalMilliseconds
    if ($remainingMs -gt 0) {
        Start-Sleep -Milliseconds ([int][Math]::Min($IntervalSeconds * 1000, $remainingMs))
    }
}

$finalStructuredLogs = Get-StructuredLogStats -LogRoot $paths.LogsRoot
$metricDeltas = [ordered]@{
    apiAttempts        = Get-CounterDelta -First $firstMetrics -Last $lastMetrics -Name "apiAttempts"
    cacheHits          = Get-CounterDelta -First $firstMetrics -Last $lastMetrics -Name "cacheHits"
    coalescedReads     = Get-CounterDelta -First $firstMetrics -Last $lastMetrics -Name "coalescedReads"
    staleResponses     = Get-CounterDelta -First $firstMetrics -Last $lastMetrics -Name "staleResponses"
    circuitRejections  = Get-CounterDelta -First $firstMetrics -Last $lastMetrics -Name "circuitRejections"
    connectivityChecks = Get-CounterDelta -First $firstMetrics -Last $lastMetrics -Name "connectivityChecks"
    recoveryProbes     = Get-CounterDelta -First $firstMetrics -Last $lastMetrics -Name "recoveryProbes"
}
$structuredLogGrowth = [long]$finalStructuredLogs.Bytes - [long]$initialStructuredLogs.Bytes
$failureEventDelta = [int]$finalStructuredLogs.FailureEvents - [int]$initialStructuredLogs.FailureEvents
$workingSetGrowth = if ($null -eq $firstWorkingSet -or $null -eq $lastWorkingSet) { $null } else { [Math]::Round($lastWorkingSet - $firstWorkingSet, 2) }
$apiAttemptsWithinLimit = if (-not $apiAttemptsGateApplicable) {
    $null
} elseif ($null -eq $metricDeltas.apiAttempts) {
    $false
} else {
    [long]$metricDeltas.apiAttempts -le [long]$apiAttemptsLimit
}

$summary = [ordered]@{
    startedAt          = $startedAt.ToString("o")
    completedAt        = [DateTimeOffset]::UtcNow.ToString("o")
    scenario           = $scenarioName
    acceptanceMode     = if ($scenarioName -eq "Observe") { "observeOnly" } else { "enforced" }
    apiAttemptsGateApplicable = $apiAttemptsGateApplicable
    releaseId          = [string]$state.releaseId
    pid                = $baselinePid
    pidStable          = $pidStable
    samples            = $samples
    http200Samples     = $http200
    healthSuccessRate  = if ($samples -eq 0) { 0 } else { [Math]::Round($http200 / $samples, 4) }
    workingSetGrowthMiB = $workingSetGrowth
    launcherLogGrowthBytes = if ($null -eq $firstLogBytes -or $null -eq $lastLogBytes) { $null } else { $lastLogBytes - $firstLogBytes }
    structuredLogGrowthBytes = $structuredLogGrowth
    spotifyFailureLogEvents = $failureEventDelta
    metricDeltas       = $metricDeltas
    thresholds         = [ordered]@{
        apiAttempts        = $apiAttemptsLimit
        tcpChecks          = 120
        spotifyFailureLogs = 15
        structuredLogBytes = 1MB
        workingSetGrowthMiB = 50
    }
    acceptance         = [ordered]@{
        allHealthHttp200       = $samples -gt 0 -and $http200 -eq $samples
        pidStable              = $pidStable
        apiAttemptsWithinLimit = $apiAttemptsWithinLimit
        # Compatibility alias for consumers of the original outage-only field.
        apiAttemptsWithin10    = if ($scenarioName -eq "Outage") { $apiAttemptsWithinLimit } else { $null }
        tcpChecksWithin120     = $null -ne $metricDeltas.connectivityChecks -and $metricDeltas.connectivityChecks -le 120
        failureLogsWithin15    = $failureEventDelta -le 15
        logGrowthBelow1MiB     = $structuredLogGrowth -lt 1MB
        workingSetGrowthBelow50MiB = $null -ne $workingSetGrowth -and $workingSetGrowth -lt 50
    }
    samplesPath        = $OutputPath
}
Write-JsonAtomic -Path $summaryPath -Value $summary
$summary | ConvertTo-Json -Depth 4
